import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';

const dist=fileURLToPath(new URL('../../src/aks/ui-dist/',import.meta.url));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const name = letter => 'Synthetic metadata '+letter;
const time = Date.UTC(2024,0,2,3,4);
const fields = {description:null,category:'other',origin:'user',scope:'global',path:'',updated_at:time,created_at:time};
const skills={items:[
  {...fields,id:1,name:name('A'),status:'active',version:'1.2.3',usage_count:0,last_used:null},
  {...fields,id:2,name:name('B'),status:'draft',scope:'project',project_name:'Demo'},
  {...fields,id:3,name:name('C'),status:'archived',version:null,usage_count:3,last_used:time},
],categories:{other:'Разное'}};
const projects={projects:[{id:'ui-project',name:'Demo',code:'AAA',path:'',last_seen:0,domains:[],memory:{},tasks:{total:0,byStatus:{}}}]};
const overview={series:[],totals:{projects:1,tasks:0,memories:0,sessions:1,proposed:0},taskStatuses:{},recent:[],days:14};
async function assetMap(directory, rel=''){
  const files=new Map();
  for(const entry of await fs.readdir(path.join(directory,rel),{withFileTypes:true})){
    const name=path.posix.join(rel,entry.name);
    if(entry.isDirectory())for(const [k,v] of await assetMap(directory,name))files.set(k,v);
    else if(entry.isFile())files.set('/'+name,await fs.readFile(path.join(directory,name)));
  }
  return files;
}
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.woff2':'font/woff2','.woff':'font/woff'};

test('S5a ordinary metadata presentation',{timeout:60000},async t=>{
  const assets=await assetMap(dist);
  const evidence={requests:[],served:{},browserAssets:{},observations:{},failures:[]};
  const json=(res,value)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(value))};
  const server=createServer((req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    const key=url.pathname==='/'?'/index.html':url.pathname;
    if(req.method!=='GET'){evidence.failures.push('unexpected method '+req.method);res.writeHead(405).end();return}
    if(key==='/api/projects'){json(res,projects);return}
    if(key==='/api/overview'){json(res,overview);return}
    if(key==='/api/skills'){
      evidence.requests.push({path:key,...Object.fromEntries(url.searchParams)});
      json(res,skills);return;
    }
    const bytes=assets.get(key);
    if(!bytes){evidence.failures.push('unexpected path '+key);res.writeHead(404).end();return}
    evidence.served[key]=sha(bytes);
    res.writeHead(200,{'Content-Type':mime[path.extname(key)]||'application/octet-stream'});res.end(bytes);
  });
  const dir=process.env.AKS_S5A_EVIDENCE;
  let browser,context;
  try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
    const origin='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({headless:true,chromiumSandbox:true,timeout:10000});
    evidence.browser=browser.version();
    context=await browser.newContext({viewport:{width:1280,height:800},timezoneId:'UTC'});
    evidence.viewport={width:1280,height:800};
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin){evidence.failures.push('unexpected non-fixture origin');return route.abort()}
      return route.continue();
    });
    const page=await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror',error=>evidence.failures.push('pageerror '+error.message));
    page.on('requestfailed',request=>evidence.failures.push('failed request '+new URL(request.url()).pathname));
    const responses=[];
    page.on('response',response=>{
      const url=new URL(response.url());
      if(url.origin!==origin||response.status()!==200){evidence.failures.push('unexpected response '+url.pathname);return}
      if(!url.pathname.startsWith('/api/'))responses.push(response);
    });
    await page.goto(origin+'/#/skills',{waitUntil:'networkidle',timeout:10000});
    const table=page.getByRole('table',{name:'Навыки'});
    const button=letter=>table.getByRole('button',{name:name(letter),exact:true});
    const parent=letter=>table.locator('tr').filter({has:page.getByRole('button',{name:name(letter),exact:true})});
    const chars=['A','B','C'];
    const expansion=async()=>Object.fromEntries(await Promise.all(chars.map(async letter=>[letter,await button(letter).getAttribute('aria-expanded')])));
    await button('A').waitFor();
    assert.deepEqual(await expansion(),{A:'false',B:'false',C:'false'});
    assert.equal(await table.locator('dl').count(),0);
    for(const letter of chars){
      const row=parent(letter);
      await button(letter).click();
      const detail=row.locator('xpath=following-sibling::tr[1]').locator('dl');
      await detail.waitFor({state:'visible'});
      const values=await detail.locator('div').evaluateAll(nodes=>nodes.map(node=>({
        label:node.querySelector('dt')?.textContent,
        value:node.querySelector('dd')?.innerText,
        visible:!!node.getBoundingClientRect().width&&!!node.getBoundingClientRect().height,
      })));
      const status={A:'Активен',B:'Черновик',C:'В архиве'}[letter];
      assert.equal(await row.getByText(status,{exact:true}).isVisible(),true);
      assert.equal(await table.locator('dl').count(),1);
      const expanded=await expansion();
      assert.deepEqual(expanded,Object.fromEntries(chars.map(c=>[c,c===letter?'true':'false'])));
      evidence.observations[letter]={values,status,expanded};
      if(dir)await page.screenshot({path:path.join(dir,letter+'-expanded.png'),timeout:5000});
      await button(letter).click();
      await detail.waitFor({state:'detached'});
      const collapsed=await expansion();
      assert.deepEqual(collapsed,{A:'false',B:'false',C:'false'});
      assert.equal(await table.locator('dl').count(),0);
      evidence.observations[letter].collapsed=collapsed;
    }
    assert.deepEqual(evidence.requests,[{path:'/api/skills',project:'all'}]);
    for(const response of responses){
      const pathname=new URL(response.url()).pathname;
      const key=pathname==='/'?'/index.html':pathname;
      evidence.browserAssets[key]=sha(await response.body());
    }
    assert.ok(evidence.browserAssets['/index.html']);
    assert.ok(Object.keys(evidence.browserAssets).some(k=>k.endsWith('.js')));
    assert.deepEqual(evidence.browserAssets,evidence.served);
    for(const [key,hash] of Object.entries(evidence.served))assert.equal(hash,sha(assets.get(key)));
    assert.deepEqual(evidence.failures,[]);
    const check=(letter,label,value)=>{
      const matches=evidence.observations[letter].values.filter(x=>x.label===label);
      assert.equal(matches.length,1,letter+': missing or duplicate '+label+' metadata row');
      assert.equal(matches[0].visible,true);
      assert.equal(matches[0].value,value);
    };
    await t.test('S5A-MISSING-METADATA',()=>{check('B','Версия','Нет данных');check('B','Использований','Нет данных')});
    await t.test('S5A-NULL-VERSION',()=>{check('C','Использований','3 · Последнее 02.01.2024, 03:04');check('C','Версия','Нет данных')});
    await t.test('S5A-KNOWN-ZERO-AND-VERSION',()=>{check('A','Версия','1.2.3');check('A','Использований','0')});
  }finally{
    await context?.close();await browser?.close();
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
    if(dir)await fs.writeFile(path.join(dir,'observations.json'),JSON.stringify(evidence,null,2)+'\n',{flag:'wx'});
  }
});

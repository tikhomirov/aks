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
const fixedTitle='Synthetic session label A';
const fixedText='Synthetic UI label A';
const query='synthetic-next';
const session={id:'ui-session',title:fixedTitle,agent:'demo',model:'',started_at:1,created_at:1,project_id:'ui-project'};
const turn={id:1,session_id:'ui-session',agent:'demo',role:'assistant',text:fixedText,ts:1};
const base={disabled:false,sessions:[session],items:[],agents:['demo'],total:1};
const projects={projects:[{id:'ui-project',name:'Demo',code:'AAA',path:'',last_seen:0,domains:[],memory:{},tasks:{total:0,byStatus:{}}}]};
const overview={series:[],totals:{projects:1,tasks:0,memories:0,sessions:1,proposed:0},taskStatuses:{},recent:[],days:14};
function latch(){
  let arrive, release;
  const arrived=new Promise(resolve=>{arrive=resolve});
  const held=new Promise(resolve=>{release=resolve});
  return {arrive,arrived,release,held};
}
async function bounded(promise,label){
  let timer;
  try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(label+' timeout')),5000)})])}
  finally{clearTimeout(timer)}
}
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

test('H4a ordinary History response presentation', {timeout:60000},async t=>{
  const assets=await assetMap(dist);
  const mode=latch(), search=latch();
  const evidence={requests:[],served:{},browserAssets:{},observations:{},failures:[]};
  const json=(res,value)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(value))};
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    const key=url.pathname==='/'?'/index.html':url.pathname;
    if(req.method!=='GET'){evidence.failures.push('unexpected method '+req.method);res.writeHead(405).end();return}
    if(key==='/api/projects'){json(res,projects);return}
    if(key==='/api/overview'){json(res,overview);return}
    if(key==='/api/history'){
      const params=Object.fromEntries(url.searchParams);
      evidence.requests.push(params);
      if(params.view==='sessions'&&!params.q&&evidence.requests.length===1){json(res,base);return}
      if(params.view==='turns'&&!params.q&&evidence.requests.length===2){
        mode.arrive(params);await mode.held;json(res,{...base,items:[turn]});return;
      }
      if(params.view==='turns'&&params.q===query&&evidence.requests.length===3){
        search.arrive(params);await search.held;json(res,{...base,items:[],total:0});return;
      }
      evidence.failures.push('unexpected history fixture step');res.writeHead(400).end();return;
    }
    const bytes=assets.get(key);
    if(!bytes){evidence.failures.push('unexpected path '+key);res.writeHead(404).end();return}
    evidence.served[key]=sha(bytes);
    res.writeHead(200,{'Content-Type':mime[path.extname(key)]||'application/octet-stream'});res.end(bytes);
  });
  const dir=process.env.AKS_H4A_EVIDENCE;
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
      if(url.origin!==origin){
        evidence.failures.push('unexpected non-fixture origin');
        return route.abort();
      }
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
    await page.goto(origin+'/#/history',{waitUntil:'networkidle',timeout:10000});
    const area=page.locator('main .workspace > .stack');
    const skeleton=area.locator('.skeleton[role=status]');
    const empty=area.getByText('Ничего не найдено',{exact:true});
    const title=area.getByText(fixedTitle,{exact:true});
    const message=area.getByText(fixedText,{exact:true});
    const input=area.getByRole('searchbox',{name:'Поиск по сообщениям…'});
    const filter=area.getByRole('heading',{name:'Фильтры'});
    const snapshot=async()=>({
      loading:await skeleton.isVisible(),loadingText:await skeleton.count()?await skeleton.innerText():null,
      empty:await empty.isVisible(),title:await title.isVisible(),message:await message.isVisible(),
      filters:await filter.isVisible(),input:await input.inputValue(),
      agent:await area.getByRole('combobox',{name:'Агент'}).isVisible(),
      author:await area.getByRole('combobox',{name:'Автор'}).isVisible(),
    });
    const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const capture=async name=>{
      const value=await snapshot();
      evidence.observations[name]=value;
      if(dir)await page.screenshot({path:path.join(dir,name+'.png'),timeout:5000});
      return value;
    };
    await title.waitFor({state:'visible'});
    await area.getByRole('heading',{name:/Сессии/}).waitFor();
    assert.equal(await skeleton.isVisible(),false);
    await area.getByRole('button',{name:'Сообщения',exact:true}).click();
    await bounded(mode.arrived,'mode request');
    await frames();
    const modePending=await capture('mode-pending');
    mode.release();
    await message.waitFor({state:'visible'});
    await area.getByRole('heading',{name:/Сообщения.*до 50 результатов/}).waitFor();
    const modeSettled=await capture('mode-settled');
    await input.fill(query);
    await input.press('Enter');
    await bounded(search.arrived,'query request');
    await frames();
    const queryPending=await capture('query-pending');
    search.release();
    await empty.waitFor({state:'visible'});
    const querySettled=await capture('query-settled');

    assert.deepEqual(evidence.requests.map(r=>[r.project,r.view,r.q||'']),[['all','sessions',''],['all','turns',''],['all','turns',query]]);
    assert.equal(modeSettled.loading,false);assert.equal(modeSettled.empty,false);assert.equal(modeSettled.message,true);assert.equal(modeSettled.title,false);
    assert.equal(querySettled.loading,false);assert.equal(querySettled.empty,true);assert.equal(querySettled.message,false);assert.equal(querySettled.input,query);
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
    const checkPending=(actual,value,label)=>{
      assert.equal(actual.loading,true,label+': missing skeleton during pending request');
      assert.match(actual.loadingText,/Загрузка…/);
      assert.equal(actual.empty,false);assert.equal(actual.title,false);assert.equal(actual.message,false);
      assert.equal(actual.filters,true);assert.equal(actual.agent,true);assert.equal(actual.author,true);assert.equal(actual.input,value);
    };
    await t.test('H4A-MODE-PENDING',()=>checkPending(modePending,'','H4A-MODE-PENDING'));
    await t.test('H4A-QUERY-PENDING',()=>checkPending(queryPending,query,'H4A-QUERY-PENDING'));
  }finally{
    mode.release();search.release();
    await context?.close();await browser?.close();
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
    if(dir)await fs.writeFile(path.join(dir,'observations.json'),JSON.stringify(evidence,null,2)+'\n',{flag:'wx'});
  }
});

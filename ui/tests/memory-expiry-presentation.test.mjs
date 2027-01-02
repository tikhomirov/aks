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
const projects={projects:[{id:'ui-project',name:'Demo',code:'AAA',path:'',last_seen:0,domains:[],memory:{},tasks:{total:0,byStatus:{}}}]};
const overview={series:[],totals:{projects:1,tasks:0,memories:8,sessions:0,proposed:0},taskStatuses:{},recent:[],days:14};
const updatedAt=Date.UTC(2023,6,8,9,10);
const fixtureCases=[
  {id:1,label:'future',expires_at:Date.UTC(2099,5,15,12,30),expected:'date'},
  {id:2,label:'past',expires_at:Date.UTC(2000,0,2,3,4),expected:'date'},
  {id:3,label:'epoch',expires_at:0,expected:'date'},
  {id:4,label:'null',expires_at:null,expected:'Не задан'},
  {id:5,label:'missing',expected:'Не задан'},
  {id:6,label:'invalid string',expires_at:'2000-01-01T00:00:00Z',expected:'Нет данных'},
  {id:7,label:'out of range',expires_at:9e15,expected:'Нет данных'},
  {id:8,label:'archived',expires_at:Date.UTC(2090,4,12,12,30),expected:'date',status:'archived'},
];
const makeMemory=fixture=>{
  const memory={
    id:fixture.id,title:'Synthetic expiry '+fixture.label,body:'Synthetic fixture '+fixture.label,
    type:'fact',scope:'global',status:fixture.status||'active',key:'synthetic-expiry-'+fixture.id,
    confidence:0.9,updated_at:updatedAt,project_code:'',project_name:'',
  };
  if(Object.hasOwn(fixture,'expires_at'))memory.expires_at=fixture.expires_at;
  return memory;
};
const memories=fixtureCases.map(makeMemory);
const dateTimeUTC = new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'short',timeZone:'UTC'});
const expectedExpiry=fixture=>fixture.expected==='date'?dateTimeUTC.format(new Date(fixture.expires_at)):fixture.expected;
const statusLabel=status=>status==='archived'?'В архиве':'Активна';
const same=(a,b)=>Object.keys(a).length===Object.keys(b).length&&Object.entries(a).every(([key,value])=>b[key]===value);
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
const listParams=status=>({project:'all',status,offset:'0',limit:'20'});
const detailParams={offset:'0',limit:'40'};

test('M4e ordinary Memory expiry presentation', {timeout:60000},async t=>{
  const assets=await assetMap(dist);
  const evidence={requests:[],served:{},browserAssets:{},observations:{},failures:[]};
  const json=(res,value)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(value))};
  const server=createServer((req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    const key=url.pathname==='/'?'/index.html':url.pathname;
    if(req.method!=='GET'){evidence.failures.push('unexpected method '+req.method);res.writeHead(405).end();return}
    if(key==='/api/projects'){json(res,projects);return}
    if(key==='/api/overview'){json(res,overview);return}
    if(key==='/api/memory'){
      const params=Object.fromEntries(url.searchParams);
      if(!['active','archived'].includes(params.status)||!same(params,listParams(params.status))){
        evidence.failures.push('unexpected memory list fixture params');res.writeHead(400).end();return;
      }
      evidence.requests.push({kind:'list',...params});
      const items=memories.filter(memory=>memory.status===params.status);
      json(res,{items,total:items.length});return;
    }
    const memory=memories.find(entry=>key==='/api/memory/'+entry.id);
    if(memory){
      const params=Object.fromEntries(url.searchParams);
      if(!same(params,detailParams)){
        evidence.failures.push('unexpected memory detail fixture params');res.writeHead(400).end();return;
      }
      evidence.requests.push({kind:'detail',id:String(memory.id),...params});
      json(res,{memory});return;
    }
    const bytes=assets.get(key);
    if(!bytes){evidence.failures.push('unexpected path '+key);res.writeHead(404).end();return}
    evidence.served[key]=sha(bytes);
    res.writeHead(200,{'Content-Type':mime[path.extname(key)]||'application/octet-stream'});res.end(bytes);
  });
  const dir=process.env.AKS_M4E_EVIDENCE;
  let browser,context;
  try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
    const origin='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({headless:true,chromiumSandbox:true,timeout:10000});
    evidence.browser=browser.version();
    context=await browser.newContext({viewport:{width:1280,height:800},timezoneId:'UTC',serviceWorkers:'block'});
    evidence.viewport={width:1280,height:800};
    await context.route('**/*',route=>{
      const request=route.request(), url=new URL(request.url());
      if(url.origin!==origin||request.method()!=='GET'){
        evidence.failures.push('unexpected non-fixture origin or method');return route.abort();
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
    const area=page.locator('main .workspace');
    const section=area.locator('section.panel.stack');
    const listLink=memory=>area.getByRole('link',{name:memory.title,exact:true});
    const statusFilter=area.getByRole('combobox',{name:'Статус записи',exact:true});
    const back=area.getByRole('link',{name:/^Назад · /});
    const detailHeading=memory=>section.getByRole('heading',{name:memory.title,exact:true});
    const detailRow=label=>section.getByText(label,{exact:true}).locator('..').locator('dd');
    const query=()=>Object.fromEntries(new URLSearchParams(new URL(page.url()).hash.split('?')[1]||''));
    const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const screenshot=async name=>{if(dir)await page.screenshot({path:path.join(dir,name+'.png'),timeout:5000})};
    const assertRow=actual=>{
      assert.equal(actual.expiryRows,1);
      assert.equal(actual.expiryVisible,true);
      assert.equal(actual.updated, dateTimeUTC.format(new Date(updatedAt)));
      assert.equal(actual.heading,actual.title);
      assert.match(actual.header,new RegExp('m_'+actual.id+'\\s*·\\s*Факт'));
      assert.equal(actual.status,actual.expectedStatus);
      assert.equal(actual.statusText,statusLabel(actual.expectedStatus));
      assert.equal(actual.listStatus,actual.expectedStatus);
      assert.equal(actual.listStatusText,statusLabel(actual.expectedStatus));
      assert.equal(actual.backRow,true);
      assert.equal(actual.backFilter,actual.expectedStatus);
      assert.deepEqual(actual.backQuery,actual.expectedStatus==='archived'?{status:'archived'}:{});
    };
    const inspect=async(fixture)=>{
      const memory=memories.find(m=>m.id===fixture.id);
      const link=listLink(memory);
      await link.waitFor();
      const listStatus=link.locator('xpath=ancestor::tr').locator('.status');
      const observedListStatus={status:await listStatus.getAttribute('data-status'),text:(await listStatus.innerText()).trim()};
      await link.click();
      await detailHeading(memory).waitFor();
      await frames();
      const row=detailRow('Срок действия');
      await row.waitFor();
      const status=section.locator('.spread .status');
      const actual={
        id:memory.id,title:memory.title,expectedStatus:memory.status,
        expiryRows:await section.getByText('Срок действия',{exact:true}).count(),
        expiryVisible:await row.isVisible(),
        expiry:(await row.innerText()).trim(),
        expectedExpiry:expectedExpiry(fixture),
        updated:(await detailRow('Обновлено').innerText()).trim(),
        heading:(await detailHeading(memory).innerText()).trim(),
        header:(await section.locator('.spread .line').innerText()).trim(),
        status:await status.getAttribute('data-status'),statusText:(await status.innerText()).trim(),
        listStatus:observedListStatus.status,listStatusText:observedListStatus.text,
        detailQuery:query(),
      };
      assert.equal(actual.expiry,actual.expectedExpiry,fixture.label);
      assert.equal(actual.detailQuery.open,'memory');
      assert.equal(actual.detailQuery.id,String(memory.id));
      await screenshot('detail-'+fixture.id);
      await back.click();
      await link.waitFor();
      await frames();
      actual.backRow=await link.isVisible();
      actual.backFilter=await statusFilter.inputValue();
      actual.backQuery=query();
      assertRow(actual);
      evidence.observations[fixture.label]=actual;
      return actual;
    };

    await page.goto(origin+'/#/memory',{waitUntil:'networkidle',timeout:10000});
    await listLink(memories[0]).waitFor();
    assert.equal(await statusFilter.inputValue(),'active');
    assert.equal(await listLink(memories[7]).isVisible(),false);
    const results=[];
    for(const fixture of fixtureCases.slice(0,7))results.push(await inspect(fixture));
    await t.test('M4E-VALID-EXPIRY-DIRECT-MILLISECONDS',()=>{
      for(const actual of results.slice(0,3)){
        assertRow(actual);assert.equal(actual.expiry,actual.expectedExpiry);
      }
      assert.equal(results[2].expiry,dateTimeUTC.format(new Date(0)));
      assert.notEqual(results[2].expiry,'Не задан');
      assert.notEqual(results[2].expiry,'Нет данных');
    });
    await t.test('M4E-NULL-AND-MISSING-EXPIRY',()=>{
      for(const actual of results.slice(3,5)){
        assertRow(actual);assert.equal(actual.expiry,'Не задан');
      }
    });
    await t.test('M4E-INVALID-AND-OUT-OF-RANGE-EXPIRY',()=>{
      for(const actual of results.slice(5,7)){
        assertRow(actual);assert.equal(actual.expiry,'Нет данных');
      }
    });

    await statusFilter.selectOption('archived');
    await listLink(memories[7]).waitFor();
    assert.equal(await statusFilter.inputValue(),'archived');
    assert.equal(await listLink(memories[0]).isVisible(),false);
    assert.deepEqual(query(),{status:'archived'});
    const archived=await inspect(fixtureCases[7]);
    await t.test('M4E-ARCHIVED-EXPIRY-PRESERVES-STATUS-AND-BACK',()=>{
      assertRow(archived);assert.equal(archived.status,'archived');
      assert.equal(archived.expiry,expectedExpiry(fixtureCases[7]));
      assert.deepEqual(archived.detailQuery,{status:'archived',open:'memory',id:'8'});
      assert.deepEqual(archived.backQuery,{status:'archived'});
    });

    const expectedRequests=[{kind:'list',...listParams('active')}];
    for(const fixture of fixtureCases.slice(0,7)){
      expectedRequests.push({kind:'detail',id:String(fixture.id),...detailParams},{kind:'list',...listParams('active')});
    }
    expectedRequests.push({kind:'list',...listParams('archived')},{kind:'detail',id:'8',...detailParams},{kind:'list',...listParams('archived')});
    assert.deepEqual(evidence.requests,expectedRequests);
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
  }finally{
    await context?.close();await browser?.close();
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
    if(dir)await fs.writeFile(path.join(dir,'observations.json'),JSON.stringify(evidence,null,2)+'\n',{flag:'wx'});
  }
});

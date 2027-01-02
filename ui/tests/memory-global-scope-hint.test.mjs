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
const hintText='Выбраны проект и глобальная область. Можно снять фильтр проекта, не меняя остальные условия поиска.';
const buttonText='Снять фильтр проекта и открыть глобальную память';
const projects={projects:[{id:'ui-project',name:'Demo',code:'AAA',path:'',last_seen:0,domains:[],memory:{},tasks:{total:0,byStatus:{}}}]};
const overview={series:[],totals:{projects:1,tasks:0,memories:1,sessions:0,proposed:0},taskStatuses:{},recent:[],days:7};
const row={id:1,title:'Synthetic memory rule',body:'Synthetic fixture rule',type:'rule',scope:'global',status:'archived',updated_at:1};
const base={project:'AAA',scope:'global',q:'m3a-zero',type:'rule',status:'archived',page:'2',days:'7'};
const cleared={scope:base.scope,q:base.q,type:base.type,status:base.status,page:base.page,days:base.days};
const nonGlobal={...base,q:'m3a-non-global',scope:'project'};
const allGlobal={...base,q:'m3a-all',project:'all'};
const pageEmpty={...base,q:'m3a-page-empty'};
const nonempty={...base,q:'m3a-nonempty',page:'1'};
const staleZero={...base,q:'m3a-stale-zero'};
const staleError={project:base.project,scope:base.scope,q:'m3a-held-error',type:base.type,status:base.status,days:base.days};
const empty={items:[],total:0};
const cases=[
  {name:'initial',query:base,result:empty,hold:'initial',status:200},
  {name:'cleared',query:cleared,result:empty,status:200},
  {name:'non-global',query:nonGlobal,result:empty,status:200},
  {name:'all-global',query:allGlobal,result:empty,status:200},
  {name:'page-empty',query:pageEmpty,result:{items:[],total:1},status:200},
  {name:'nonempty',query:nonempty,result:{items:[row],total:1},status:200},
  {name:'stale-zero',query:staleZero,result:empty,status:200},
  {name:'stale-error',query:staleError,result:{error:'Synthetic fixture error'},hold:'error',status:503},
];
const paramsFor=query=>({
  project:query.project||'all',q:query.q,scope:query.scope,type:query.type,status:query.status,
  offset:String((Number(query.page||'1')-1)*20),limit:'20',
});
const same=(a,b)=>Object.keys(a).length===Object.keys(b).length&&Object.entries(a).every(([key,value])=>b[key]===value);
const encodeQuery=query=>new URLSearchParams(query).toString();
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

test('M3a ordinary Memory global-scope empty hint presentation', {timeout:60000},async t=>{
  const assets=await assetMap(dist);
  const gates={initial:latch(),error:latch()};
  const evidence={requests:[],served:{},browserAssets:{},observations:{},failures:[]};
  const json=(res,value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value))};
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    const key=url.pathname==='/'?'/index.html':url.pathname;
    if(req.method!=='GET'){evidence.failures.push('unexpected method '+req.method);res.writeHead(405).end();return}
    if(key==='/api/projects'){json(res,projects);return}
    if(key==='/api/overview'){json(res,overview);return}
    if(key==='/api/memory'){
      const params=Object.fromEntries(url.searchParams);
      const fixture=cases.find(c=>same(params,paramsFor(c.query)));
      if(!fixture){
        evidence.failures.push('unexpected memory fixture params');res.writeHead(400).end();return;
      }
      evidence.requests.push({name:fixture.name,...params});
      if(fixture.hold){gates[fixture.hold].arrive(params);await gates[fixture.hold].held}
      json(res,fixture.result,fixture.status);return;
    }
    const bytes=assets.get(key);
    if(!bytes){evidence.failures.push('unexpected path '+key);res.writeHead(404).end();return}
    evidence.served[key]=sha(bytes);
    res.writeHead(200,{'Content-Type':mime[path.extname(key)]||'application/octet-stream'});res.end(bytes);
  });
  const dir=process.env.AKS_M3A_EVIDENCE;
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
    const isExpectedError=(url,status)=>url.pathname==='/api/memory'&&status===503&&same(Object.fromEntries(url.searchParams),paramsFor(staleError));
    page.on('response',response=>{
      const url=new URL(response.url());
      if(url.origin!==origin||(!isExpectedError(url,response.status())&&response.status()!==200)){
        evidence.failures.push('unexpected response '+url.pathname);return;
      }
      if(!url.pathname.startsWith('/api/'))responses.push(response);
    });
    const area=page.locator('main .workspace');
    const hint=area.getByText(hintText,{exact:true});
    const clear=area.getByRole('button',{name:buttonText,exact:true});
    const generic=area.getByText('Подходящих записей нет',{exact:true});
    const error=area.getByRole('alert').filter({hasText:'Synthetic fixture error'});
    const skeleton=area.locator('.skeleton[role=status]');
    const busy=area.locator('section.panel[aria-busy="true"]');
    const settledSection=area.locator('section.panel[aria-busy="false"]');
    const item=area.getByRole('link',{name:row.title,exact:true});
    const input=area.getByRole('searchbox',{name:'Поиск по тексту…'});
    const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const routeQuery=()=>Object.fromEntries(new URLSearchParams(new URL(page.url()).hash.split('?')[1]||''));
    const snapshot=async()=>({
      query:routeQuery(),hint:await hint.isVisible(),button:await clear.isVisible(),
      generic:await generic.isVisible(),error:await error.isVisible(),loading:await skeleton.isVisible()||await busy.isVisible(),
      row:await item.isVisible(),total:await settledSection.locator('.panel-head h2 small').count()? (await settledSection.locator('.panel-head h2 small').innerText()).trim():null,
    });
    const capture=async name=>{
      const value=await snapshot();
      evidence.observations[name]=value;
      if(dir)await page.screenshot({path:path.join(dir,name+'.png'),timeout:5000});
      return value;
    };
    const waitResponse=fixture=>page.waitForResponse(response=>{
      const url=new URL(response.url());
      return url.origin===origin&&url.pathname==='/api/memory'&&response.status()===fixture.status&&same(Object.fromEntries(url.searchParams),paramsFor(fixture.query));
    });
    const settle=async pending=>{
      const response=await pending;
      await response.finished();
      await frames();
      await settledSection.waitFor();
    };
    const assertHidden=actual=>{
      assert.equal(actual.hint,false);assert.equal(actual.button,false);
    };
    const assertVisibleZero=actual=>{
      assert.equal(actual.hint,true);assert.equal(actual.button,true);
      assert.equal(actual.generic,true);assert.equal(actual.error,false);
      assert.equal(actual.loading,false);assert.equal(actual.total,'0');
    };
    const navigate=async fixture=>{
      const pending=waitResponse(fixture);
      await page.goto(origin+'/#/memory?'+encodeQuery(fixture.query),{waitUntil:'domcontentloaded',timeout:10000});
      await settle(pending);
      const actual=await capture(fixture.name);
      assert.deepEqual(actual.query,fixture.query);
      return actual;
    };

    const initialResponse=waitResponse(cases[0]);
    await page.goto(origin+'/#/memory?'+encodeQuery(base),{waitUntil:'domcontentloaded',timeout:10000});
    await bounded(gates.initial.arrived,'initial fixture request');
    await input.waitFor();
    await frames();
    const pending=await capture('initial-pending');
    assertHidden(pending);assert.equal(pending.loading,true);
    assert.deepEqual(pending.query,base);
    gates.initial.release();
    await settle(initialResponse);
    await hint.waitFor();
    const shown=await capture('initial-zero');
    assertVisibleZero(shown);
    assert.deepEqual(shown.query,base);
    assert.deepEqual(evidence.requests.map(r=>r.name),['initial']);
    const clearResponse=waitResponse(cases[1]);
    await clear.click();
    await settle(clearResponse);
    const after=await capture('explicit-clear-project');
    assert.deepEqual(after.query,cleared);
    assertHidden(after);assert.equal(after.generic,true);assert.equal(after.total,'0');
    assert.equal(after.error,false);assert.equal(after.loading,false);
    await t.test('M3A-GENUINE-EMPTY-HINT-AND-EXPLICIT-CLEAR',()=>{
      assertHidden(pending);
      assertVisibleZero(shown);
      assert.deepEqual(shown.query,base);
      assert.deepEqual(after.query,cleared);
      assertHidden(after);
      assert.deepEqual(paramsFor(cleared),{
        project:'all',q:base.q,scope:'global',type:'rule',status:'archived',offset:'20',limit:'20',
      });
    });

    const negatives={};
    for(const fixture of cases.slice(2,6)){
      const actual=await navigate(fixture);
      assertHidden(actual);
      assert.equal(actual.loading,false);assert.equal(actual.error,false);
      negatives[fixture.name]=actual;
    }
    await t.test('M3A-NONMATCHING-SCOPE-AND-RESULTS',()=>{
      for(const actual of Object.values(negatives))assertHidden(actual);
      assert.equal(negatives['non-global'].generic,true);assert.equal(negatives['non-global'].total,'0');
      assert.equal(negatives['all-global'].generic,true);assert.equal(negatives['all-global'].total,'0');
      assert.equal(negatives['page-empty'].generic,true);assert.equal(negatives['page-empty'].total,'1');
      assert.equal(negatives.nonempty.generic,false);assert.equal(negatives.nonempty.row,true);assert.equal(negatives.nonempty.total,'1');
    });

    const previous=await navigate(cases[6]);
    assertVisibleZero(previous);
    const errorResponse=waitResponse(cases[7]);
    await input.fill(staleError.q);
    await input.press('Enter');
    await bounded(gates.error.arrived,'held error fixture request');
    await frames();
    const stalePending=await capture('stale-pending');
    assertHidden(stalePending);assert.equal(stalePending.loading,true);assert.equal(stalePending.error,false);
    assert.equal(stalePending.generic,false);
    assert.deepEqual(stalePending.query,staleError);
    gates.error.release();
    await (await errorResponse).finished();
    await error.waitFor();
    const errored=await capture('stale-error');
    await t.test('M3A-STALE-LOADING-AND-ERROR-SUPPRESS-HINT',()=>{
      assertVisibleZero(previous);
      assertHidden(stalePending);assert.equal(stalePending.loading,true);
      assert.equal(stalePending.generic,false);
      assertHidden(errored);assert.equal(errored.error,true);assert.equal(errored.loading,false);
      assert.deepEqual(errored.query,staleError);
    });

    assert.deepEqual(evidence.requests,cases.map(c=>({name:c.name,...paramsFor(c.query)})));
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
    gates.initial.release();gates.error.release();
    await context?.close();await browser?.close();
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
    if(dir)await fs.writeFile(path.join(dir,'observations.json'),JSON.stringify(evidence,null,2)+'\n',{flag:'wx'});
  }
});

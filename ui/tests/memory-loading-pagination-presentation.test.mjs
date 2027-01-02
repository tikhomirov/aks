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
const clearText='Снять фильтр проекта и открыть глобальную память';
const projects={projects:[{id:'ui-project',name:'Demo',code:'AAA',path:'',last_seen:0,domains:[],memory:{},tasks:{total:0,byStatus:{}}}]};
const overview={series:[],totals:{projects:1,tasks:0,memories:45,sessions:0,proposed:0},taskStatuses:{},recent:[],days:7};
const base={project:'AAA',scope:'global',q:'memory-polish-zero',type:'rule',status:'archived',page:'2',days:'7'};
const {project:_,...cleared}=base;
const {page:__,...filterQuery}=cleared;
const searched={...filterQuery,q:'memory-polish-positive'};
const page2={...searched,page:'2'};
const page3={...searched,page:'3'};
const empty={items:[],total:0};
const entries=(start,end)=>Array.from({length:end-start+1},(_,i)=>({
  id:start+i,title:'Synthetic memory '+String(start+i).padStart(2,'0'),body:'Canned fixture only',type:'rule',scope:'global',status:'archived',updated_at:1,
}));
const pageResult=(start,end)=>({items:entries(start,end),total:45});
const cases=[
  {name:'initial',query:base,result:empty,hold:true,status:200},
  {name:'clear-project',query:cleared,result:empty,hold:true,status:200},
  {name:'filter-error',query:searched,result:{error:'Synthetic fixture error'},hold:true,status:503},
  {name:'retry-positive',query:searched,result:pageResult(1,20),hold:true,status:200},
  {name:'page-two',query:page2,result:pageResult(21,40),hold:true,status:200},
  {name:'page-three',query:page3,result:pageResult(41,45),hold:true,status:200},
  {name:'previous-page-two',query:page2,result:pageResult(21,40),hold:true,status:200},
];
const paramsFor=query=>({
  project:query.project||'all',q:query.q,scope:query.scope,type:query.type,status:query.status,
  offset:String((Number(query.page||'1')-1)*20),limit:'20',
});
const same=(a,b)=>Object.keys(a).length===Object.keys(b).length&&Object.entries(a).every(([key,value])=>b[key]===value);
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

test('Ordinary Memory loading and pagination presentation',{timeout:60000},async t=>{
  const assets=await assetMap(dist);
  const gates=Object.fromEntries(cases.map(c=>[c.name,latch()]));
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
      const fixture=cases[evidence.requests.length];
      if(!fixture||!same(params,paramsFor(fixture.query))){
        evidence.failures.push('unexpected memory fixture params or order');res.writeHead(400).end();return;
      }
      evidence.requests.push({name:fixture.name,...params});
      gates[fixture.name].arrive(params);
      await gates[fixture.name].held;
      json(res,fixture.result,fixture.status);return;
    }
    const bytes=assets.get(key);
    if(!bytes){evidence.failures.push('unexpected path '+key);res.writeHead(404).end();return}
    evidence.served[key]=sha(bytes);
    res.writeHead(200,{'Content-Type':mime[path.extname(key)]||'application/octet-stream'});res.end(bytes);
  });
  const dir=process.env.AKS_MEMORY_LOADING_EVIDENCE;
  let browser,context;
  try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
    const origin='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({headless:true,chromiumSandbox:true,timeout:10000});
    evidence.browser=browser.version();
    context=await browser.newContext({viewport:{width:1280,height:800},timezoneId:'UTC',serviceWorkers:'block'});
    evidence.viewport={width:1280,height:800};
    await context.route('**/*',route=>{
      const request=route.request(),url=new URL(request.url());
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
      const expectedError=url.pathname==='/api/memory'&&response.status()===503&&same(Object.fromEntries(url.searchParams),paramsFor(searched));
      if(url.origin!==origin||(!expectedError&&response.status()!==200)){
        evidence.failures.push('unexpected response '+url.pathname);return;
      }
      if(!url.pathname.startsWith('/api/'))responses.push(response);
    });
    const area=page.locator('main .workspace');
    const hint=area.getByText(hintText,{exact:true});
    const clear=area.getByRole('button',{name:clearText,exact:true});
    const generic=area.getByText('Подходящих записей нет',{exact:true});
    const error=area.getByRole('alert').filter({hasText:'Synthetic fixture error'});
    const skeleton=area.locator('.skeleton[role=status]');
    const result=area.locator('section.panel[aria-busy="false"]');
    const count=area.locator('section.panel[aria-busy] .panel-head h2 small');
    const rows=area.locator('table tbody .row-link');
    const csv=area.getByRole('button',{name:'Скачать текущую страницу',exact:true});
    const segments=area.locator('.segments');
    const pager=area.locator('.pager');
    const prev=area.getByRole('button',{name:'Предыдущая страница',exact:true});
    const next=area.getByRole('button',{name:'Следующая страница',exact:true});
    const input=area.getByRole('searchbox',{name:'Поиск по тексту…'});
    const type=area.getByRole('combobox',{name:'Тип записи'});
    const scope=area.getByRole('combobox',{name:'Область записи'});
    const status=area.getByRole('combobox',{name:'Статус записи'});
    const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const routeQuery=()=>Object.fromEntries(new URLSearchParams(new URL(page.url()).hash.split('?')[1]||''));
    const snapshot=async()=>({
      query:routeQuery(),filters:{q:await input.inputValue(),type:await type.inputValue(),scope:await scope.inputValue(),status:await status.inputValue()},
      filtersVisible:await input.isVisible()&&await type.isVisible()&&await scope.isVisible()&&await status.isVisible(),
      skeleton:await skeleton.isVisible(),error:await error.isVisible(),generic:await generic.isVisible(),
      hint:await hint.isVisible(),clear:await clear.isVisible(),rows:await rows.allTextContents(),
      count:await count.isVisible()?(await count.innerText()).trim():null,csv:await csv.isVisible(),segments:await segments.isVisible(),
      pager:await pager.isVisible()?(await pager.innerText()).trim():null,
      prev:await prev.isVisible()?await prev.isEnabled():null,next:await next.isVisible()?await next.isEnabled():null,
    });
    const capture=async name=>{
      const value=await snapshot();evidence.observations[name]=value;
      if(dir)await page.screenshot({path:path.join(dir,name+'.png'),timeout:5000});
      return value;
    };
    const assertFilters=(actual,query)=>{
      assert.deepEqual(actual.query,query);
      assert.equal(actual.filtersVisible,true);
      assert.deepEqual(actual.filters,{q:query.q,type:query.type,scope:query.scope,status:query.status});
    };
    const assertNoResult=actual=>{
      assert.deepEqual(actual.rows,[]);assert.equal(actual.count,null);assert.equal(actual.csv,false);assert.equal(actual.segments,false);
      assert.equal(actual.generic,false);assert.equal(actual.hint,false);assert.equal(actual.clear,false);
      assert.equal(actual.pager,null);assert.equal(actual.prev,null);assert.equal(actual.next,null);
    };
    const assertPending=(actual,query)=>{
      assertFilters(actual,query);assertNoResult(actual);assert.equal(actual.skeleton,true);assert.equal(actual.error,false);
    };
    const assertZero=(actual,query,showHint)=>{
      assertFilters(actual,query);assert.deepEqual(actual.rows,[]);assert.equal(actual.count,'0');
      assert.equal(actual.skeleton,false);assert.equal(actual.error,false);assert.equal(actual.generic,true);
      assert.equal(actual.hint,showHint);assert.equal(actual.clear,showHint);assert.equal(actual.pager,null);
      assert.equal(actual.prev,null);assert.equal(actual.next,null);
    };
    const assertPositive=(actual,fixture,pageNumber)=>{
      assertFilters(actual,fixture.query);assert.equal(actual.skeleton,false);assert.equal(actual.error,false);
      assert.equal(actual.generic,false);assert.equal(actual.hint,false);assert.equal(actual.clear,false);
      assert.equal(actual.count,'45');assert.equal(actual.csv,true);assert.equal(actual.segments,true);
      assert.deepEqual(actual.rows,fixture.result.items.map(row=>row.title));
      assert.equal(actual.pager,pageNumber+' из 3');assert.equal(actual.prev,pageNumber>1);assert.equal(actual.next,pageNumber<3);
    };
    const waitResponse=fixture=>page.waitForResponse(response=>{
      const url=new URL(response.url());
      return url.origin===origin&&url.pathname==='/api/memory'&&response.status()===fixture.status&&same(Object.fromEntries(url.searchParams),paramsFor(fixture.query));
    });
    const heldStep=async(fixture,action)=>{
      const pendingResponse=waitResponse(fixture);
      await action();await bounded(gates[fixture.name].arrived,fixture.name+' request');
      await input.waitFor();await skeleton.waitFor();await frames();
      const pending=await capture(fixture.name+'-pending');
      assertPending(pending,fixture.query);
      gates[fixture.name].release();
      await (await pendingResponse).finished();
      if(fixture.status===503)await error.waitFor();else await result.waitFor();
      await frames();
      return {pending,settled:await capture(fixture.name+'-settled')};
    };

    const initial=await heldStep(cases[0],()=>page.goto(origin+'/#/memory?'+new URLSearchParams(base),{waitUntil:'domcontentloaded',timeout:10000}));
    const removal=await heldStep(cases[1],()=>clear.click());
    await t.test('MEMORY-INITIAL-ZERO-PAGE-AND-EXPLICIT-CLEAR',()=>{
      assertPending(initial.pending,base);assertZero(initial.settled,base,true);
      assertPending(removal.pending,cleared);assertZero(removal.settled,cleared,false);
      assert.equal(initial.settled.query.page,'2');assert.equal(removal.settled.query.page,'2');
      assert.equal(Object.hasOwn(removal.settled.query,'project'),false);
    });
    const failed=await heldStep(cases[2],async()=>{await input.fill(searched.q);await input.press('Enter')});
    await t.test('MEMORY-STALE-EMPTY-HIDDEN-WHILE-FILTERING-AND-ON-ERROR',()=>{
      assertPending(failed.pending,searched);assertFilters(failed.settled,searched);assertNoResult(failed.settled);
      assert.equal(failed.settled.error,true);assert.equal(failed.settled.skeleton,false);
    });
    const retry=await heldStep(cases[3],()=>error.getByRole('button',{name:'Повторить',exact:true}).click());
    await t.test('MEMORY-RETRY-REPLACES-ERROR-WITH-TRUTHFUL-RESULTS',()=>{
      assertPending(retry.pending,searched);assertPositive(retry.settled,cases[3],1);
    });
    const second=await heldStep(cases[4],()=>next.click());
    const third=await heldStep(cases[5],()=>next.click());
    const previous=await heldStep(cases[6],()=>prev.click());
    await t.test('MEMORY-POSITIVE-PAGINATION-HIDES-STALE-ROWS-AND-CONTROLS',()=>{
      assertPending(second.pending,page2);assertPositive(second.settled,cases[4],2);
      assertPending(third.pending,page3);assertPositive(third.settled,cases[5],3);
      assertPending(previous.pending,page2);assertPositive(previous.settled,cases[6],2);
    });

    assert.deepEqual(evidence.requests,cases.map(c=>({name:c.name,...paramsFor(c.query)})));
    for(const response of responses){
      const pathname=new URL(response.url()).pathname,key=pathname==='/'?'/index.html':pathname;
      evidence.browserAssets[key]=sha(await response.body());
    }
    assert.ok(evidence.browserAssets['/index.html']);
    assert.ok(Object.keys(evidence.browserAssets).some(k=>k.endsWith('.js')));
    assert.deepEqual(evidence.browserAssets,evidence.served);
    for(const [key,hash] of Object.entries(evidence.served))assert.equal(hash,sha(assets.get(key)));
    assert.deepEqual(evidence.failures,[]);
  }finally{
    for(const gate of Object.values(gates))gate.release();
    await context?.close();await browser?.close();
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
    if(dir)await fs.writeFile(path.join(dir,'observations.json'),JSON.stringify(evidence,null,2)+'\n',{flag:'wx'});
  }
});

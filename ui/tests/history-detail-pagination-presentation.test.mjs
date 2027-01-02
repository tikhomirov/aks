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
const overview={series:[],totals:{projects:1,tasks:0,memories:0,sessions:31,proposed:0},taskStatuses:{},recent:[],days:14};
const pad=n=>String(n).padStart(2,'0');
const sessions=Array.from({length:31},(_,i)=>({id:'h4b-session-'+pad(i+1),title:'Synthetic session '+pad(i+1),agent:'demo',model:'',started_at:1,created_at:1,project_id:'ui-project'}));
const turn=(session,n)=>({id:n,session_id:session.id,agent:'demo',role:'assistant',text:session.title+' / synthetic row '+pad(n),ts:1});
const listQuery={project:'AAA',agent:'demo',view:'sessions'};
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

test('H4b ordinary History detail pagination presentation', {timeout:60000},async t=>{
  const assets=await assetMap(dist);
  const next=latch(), previous=latch();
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
      evidence.requests.push({kind:'history',...params});
      if(params.project!==listQuery.project||params.agent!==listQuery.agent||params.view!=='sessions'||params.limit!=='50'||!['0','30'].includes(params.offset)||params.q||params.role){
        evidence.failures.push('unexpected history fixture params');res.writeHead(400).end();return;
      }
      const offset=Number(params.offset);
      json(res,{disabled:false,sessions:sessions.slice(offset,offset+30),items:[],agents:['demo'],total:sessions.length});return;
    }
    const session=sessions.find(s=>key==='/api/sessions/'+s.id);
    if(session&&(session===sessions[0]||session===sessions[30])){
      const params=Object.fromEntries(url.searchParams);
      const offset=Number(params.offset);
      evidence.requests.push({kind:'detail',session:session.id,...params});
      if(!['0','40'].includes(params.offset)||params.limit!=='40'){
        evidence.failures.push('unexpected detail fixture params');res.writeHead(400).end();return;
      }
      if(session===sessions[30]){
        const count=evidence.requests.filter(r=>r.kind==='detail'&&r.session===session.id&&r.offset===params.offset).length;
        if(offset===40&&count===1){next.arrive(params);await next.held}
        if(offset===0&&count===2){previous.arrive(params);await previous.held}
      }
      json(res,{session,turns:Array.from({length:Math.min(40,42-offset)},(_,i)=>turn(session,offset+i+1)),total:42});return;
    }
    const bytes=assets.get(key);
    if(!bytes){evidence.failures.push('unexpected path '+key);res.writeHead(404).end();return}
    evidence.served[key]=sha(bytes);
    res.writeHead(200,{'Content-Type':mime[path.extname(key)]||'application/octet-stream'});res.end(bytes);
  });
  const dir=process.env.AKS_H4B_EVIDENCE;
  let browser,context;
  try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
    const origin='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({headless:true,chromiumSandbox:true,timeout:10000});
    evidence.browser=browser.version();
    context=await browser.newContext({viewport:{width:1280,height:800},timezoneId:'UTC',serviceWorkers:'block'});
    evidence.viewport={width:1280,height:800};
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin){
        evidence.failures.push('unexpected non-fixture origin');return route.abort();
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
    const skeleton=area.locator('.skeleton[role=status]');
    const empty=area.getByText('В сессии нет сообщений',{exact:true});
    const rows=area.locator('article .pre');
    const pager=area.locator('.pager');
    const nextButton=area.getByRole('button',{name:'Далее',exact:true});
    const previousButton=area.getByRole('button',{name:'Ранее',exact:true});
    const sessionLink=session=>area.getByRole('link',{name:session.title,exact:true});
    const detailHeading=session=>area.getByRole('heading',{name:session.title,exact:true});
    const back=area.getByRole('link',{name:/^Назад · /});
    const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const routeQuery=()=>Object.fromEntries(new URLSearchParams(new URL(page.url()).hash.split('?')[1]||''));
    const snapshot=async()=>({
      loading:await skeleton.isVisible(),loadingText:await skeleton.count()?await skeleton.innerText():null,
      empty:await empty.isVisible(),rows:await rows.allTextContents(),
      range:await pager.count()?await pager.innerText():null,
      nextEnabled:await nextButton.isVisible()?await nextButton.isEnabled():null,
      previousEnabled:await previousButton.isVisible()?await previousButton.isEnabled():null,
      query:routeQuery(),
    });
    const capture=async name=>{
      const value=await snapshot();
      evidence.observations[name]=value;
      if(dir)await page.screenshot({path:path.join(dir,name+'.png'),timeout:5000});
      return value;
    };
    const assertQuery=(actual,expected)=>assert.deepEqual(actual,expected);
    const assertPending=actual=>{
      assert.equal(actual.loading,true);assert.match(actual.loadingText,/Загрузка…/);
      assert.equal(actual.empty,false);assert.deepEqual(actual.rows,[]);assert.equal(actual.range,null);
      assert.equal(actual.nextEnabled,null);assert.equal(actual.previousEnabled,null);
    };
    const assertPage=(actual,session,start,end)=>{
      assert.equal(actual.loading,false);assert.equal(actual.empty,false);
      assert.deepEqual(actual.rows,Array.from({length:end-start+1},(_,i)=>turn(session,start+i).text));
      assert.equal(actual.range.trim(),start+'–'+end+' из 42');
      assert.equal(actual.nextEnabled,end<42);assert.equal(actual.previousEnabled,start>1);
    };
    const loadList=async()=>{
      await page.goto(origin+'/#/history?'+encodeQuery(listQuery),{waitUntil:'networkidle',timeout:10000});
      await sessionLink(sessions[0]).waitFor();
    };
    const settled=async(session,row)=>{
      await area.getByText(turn(session,row).text,{exact:true}).waitFor();
      await frames();
    };

    await loadList();
    const listNext=area.getByRole('button',{name:'Следующая страница',exact:true});
    await listNext.click();
    const second=sessions[30];
    await sessionLink(second).waitFor();
    assert.equal(await sessionLink(sessions[0]).isVisible(),false);
    assertQuery(routeQuery(),{...listQuery,page:'2'});
    evidence.observations['list-page-2']={query:routeQuery(),row:await sessionLink(second).innerText(),range:(await pager.innerText()).trim()};
    assert.equal(evidence.observations['list-page-2'].range,'2 из 2');
    await sessionLink(second).click();
    await detailHeading(second).waitFor();
    await settled(second,40);
    const initial=await capture('detail-initial');
    assertPage(initial,second,1,40);
    assertQuery(initial.query,{...listQuery,page:'2',open:'session',id:second.id});
    await nextButton.click();
    await bounded(next.arrived,'next detail request');
    await frames();
    const pendingNext=await capture('detail-next-pending');
    next.release();
    await settled(second,42);
    const final=await capture('detail-next-settled');
    await previousButton.click();
    await bounded(previous.arrived,'previous detail request');
    await frames();
    const pendingPrevious=await capture('detail-previous-pending');
    previous.release();
    await settled(second,40);
    const restored=await capture('detail-previous-settled');
    await back.click();
    await sessionLink(second).waitFor({state:'visible',timeout:5000});
    const listRestored={query:routeQuery(),row:await sessionLink(second).innerText(),range:(await pager.innerText()).trim(),firstRowVisible:await sessionLink(sessions[0]).isVisible()};
    evidence.observations['list-page-2-restored']=listRestored;

    await t.test('H4B-DETAIL-PENDING-AND-RANGE',()=>{
      assertPending(pendingNext);assertPage(final,second,41,42);
      assertPending(pendingPrevious);assertPage(restored,second,1,40);
    });
    await t.test('H4B-DETAIL-BACK-PRESERVES-LIST-CONTEXT',()=>{
      assertQuery(pendingNext.query,{...listQuery,page:'2',open:'session',id:second.id,turn:'40'});
      assertQuery(final.query,pendingNext.query);
      assertQuery(pendingPrevious.query,{...listQuery,page:'2',open:'session',id:second.id,turn:'0'});
      assertQuery(restored.query,pendingPrevious.query);
      assertQuery(listRestored.query,{...listQuery,page:'2'});
      assert.equal(listRestored.row,second.title);assert.equal(listRestored.range,'2 из 2');assert.equal(listRestored.firstRowVisible,false);
    });

    await loadList();
    const first=sessions[0];
    assertQuery(routeQuery(),listQuery);
    await sessionLink(first).click();
    await settled(first,40);
    const firstInitial=await capture('no-list-page-initial');
    await nextButton.click();
    await settled(first,42);
    const firstNext=await capture('no-list-page-next');
    await previousButton.click();
    await settled(first,40);
    const firstPrevious=await capture('no-list-page-previous');
    await back.click();
    await sessionLink(first).waitFor();
    const firstRestored={query:routeQuery(),row:await sessionLink(first).innerText(),range:(await pager.innerText()).trim(),secondPageRowVisible:await sessionLink(second).isVisible()};
    evidence.observations['no-list-page-restored']=firstRestored;
    await t.test('H4B-DETAIL-ABSENT-LIST-PAGE',()=>{
      assertQuery(firstInitial.query,{...listQuery,open:'session',id:first.id});
      assertQuery(firstNext.query,{...listQuery,open:'session',id:first.id,turn:'40'});
      assertQuery(firstPrevious.query,{...listQuery,open:'session',id:first.id,turn:'0'});
      assertPage(firstNext,first,41,42);assertPage(firstPrevious,first,1,40);
      assertQuery(firstRestored.query,listQuery);
      assert.equal(firstRestored.row,first.title);assert.equal(firstRestored.range,'1 из 2');assert.equal(firstRestored.secondPageRowVisible,false);
    });
    assert.deepEqual(evidence.requests.filter(r=>r.kind==='detail').map(r=>[r.session,r.offset]),[
      [second.id,'0'],[second.id,'40'],[second.id,'0'],[first.id,'0'],[first.id,'40'],[first.id,'0'],
    ]);
    assert.deepEqual(evidence.requests.filter(r=>r.kind==='history').map(r=>r.offset),['0','30','30','0','0']);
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
    next.release();previous.release();
    await context?.close();await browser?.close();
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
    if(dir)await fs.writeFile(path.join(dir,'observations.json'),JSON.stringify(evidence,null,2)+'\n',{flag:'wx'});
  }
});

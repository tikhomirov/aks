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
const states=['planned','in_progress','blocked','done','not_done','cancelled'];
const names=['В плане','В работе','Заблокирована','Выполнена','Не выполнена','Отменена'];
const title=n=>'Synthetic board item '+String(n).padStart(2,'0');
const id=n=>'UI-'+String(n).padStart(2,'0');
const tasks={items:Array.from({length:24},(_,i)=>({
  id:id(i+1),description:title(i+1),status:states[i%6],kind:['code','docs','non-code'][i%3],
  project_code:'AAA',project_name:'Demo',project_id:'ui-project',
  assignee:i===0?'Demo assignee':'',role:i===1?'Demo role':'',
  updated_at:Date.UTC(2024,0,24-i),created_at:Date.UTC(2023,0,i+1),revision:1,score:null,
}))};
const first=[['UI-01','UI-07','UI-13','UI-19'],['UI-02','UI-08','UI-14','UI-20'],['UI-03','UI-09','UI-15'],['UI-04','UI-10','UI-16'],['UI-05','UI-11','UI-17'],['UI-06','UI-12','UI-18']];
const second=[[],[],['UI-21'],['UI-22'],['UI-23'],['UI-24']];
const planned=[['UI-01','UI-07','UI-13','UI-19'],[],[],[],[],[]];
const sorted=[['UI-19','UI-13','UI-07'],['UI-20','UI-14','UI-08'],['UI-21','UI-15','UI-09'],['UI-22','UI-16','UI-10'],['UI-23','UI-17','UI-11','UI-05'],['UI-24','UI-18','UI-12','UI-06']];
const firstList=['UI-01','UI-02','UI-03','UI-04','UI-05','UI-06','UI-07','UI-08','UI-09','UI-10','UI-11','UI-12','UI-13','UI-14','UI-15','UI-16','UI-17','UI-18','UI-19','UI-20'];
const secondList=['UI-21','UI-22','UI-23','UI-24'];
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

test('T4a ordinary read-only task board',{timeout:60000},async t=>{
  const assets=await assetMap(dist);
  const evidence={requests:[],served:{},browserAssets:{},observations:{},failures:[]};
  const json=(res,value)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(value))};
  const server=createServer((req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    const key=url.pathname==='/'?'/index.html':url.pathname;
    if(req.method!=='GET'){evidence.failures.push('unexpected method '+req.method);res.writeHead(405).end();return}
    if(key==='/api/projects'){json(res,projects);return}
    if(key==='/api/overview'){json(res,overview);return}
    if(key==='/api/tasks'){
      evidence.requests.push({path:key,...Object.fromEntries(url.searchParams)});
      json(res,tasks);return;
    }
    const bytes=assets.get(key);
    if(!bytes){evidence.failures.push('unexpected path '+key);res.writeHead(404).end();return}
    evidence.served[key]=sha(bytes);
    res.writeHead(200,{'Content-Type':mime[path.extname(key)]||'application/octet-stream'});res.end(bytes);
  });
  const dir=process.env.AKS_T4A_EVIDENCE;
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
    await page.goto(origin+'/#/tasks',{waitUntil:'networkidle',timeout:10000});
    const area=page.locator('main .workspace');
    const table=area.getByRole('table');
    const modeBoard=area.getByRole('button',{name:'Доска',exact:true});
    const modeList=area.getByRole('button',{name:'Список',exact:true});
    const board=area.getByRole('region',{name:'Доска задач',exact:true});
    const status=area.getByRole('combobox',{name:'Статус задачи'});
    const kind=area.getByRole('combobox',{name:'Тип задачи'});
    const order=area.getByRole('button',{name:'По созданию',exact:true});
    const search=area.getByRole('searchbox',{name:'Задача, ID или исполнитель…'});
    const pager=area.locator('.pager');
    const routeFields=()=>Object.fromEntries(new URLSearchParams(new URL(page.url()).hash.split('?')[1]||''));
    const tableIds=()=>table.locator('tbody tr td:first-child').allTextContents();
    const capture=async (label,value)=>{
      evidence.observations[label]=value;
      if(dir)await page.screenshot({path:path.join(dir,label+'.png'),timeout:5000,fullPage:true});
    };
    const exactAssets=async()=>{
      assert.deepEqual(evidence.requests,[{path:'/api/tasks',project:'all'}]);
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
    };
    await table.getByText('UI-20',{exact:true}).waitFor();
    const initial={ids:await tableIds(),range:(await pager.innerText()).trim(),count:await area.locator('.panel-head').filter({has:page.getByRole('heading',{name:'Задачи',exact:true})}).locator('.small').innerText(),
      route:routeFields(),search:await search.isVisible(),status:await status.isVisible(),kind:await kind.isVisible(),order:await order.isVisible()};
    assert.deepEqual(initial.ids,firstList);assert.equal(initial.count,'24');assert.equal(initial.range,'1 из 2');
    assert.ok(initial.search&&initial.status&&initial.kind&&initial.order);assert.deepEqual(initial.route,{});
    await capture('initial-list',initial);
    if(!await modeBoard.isVisible()){
      evidence.observations.boardAvailable=false;
      await exactAssets();
      await t.test('T4A-READONLY-BOARD',()=>assert.equal(false,true,'T4A-READONLY-BOARD: missing visible Доска switch'));
      return;
    }
    assert.equal(await modeList.getAttribute('aria-pressed'),'true');
    assert.equal(await modeBoard.getAttribute('aria-pressed'),'false');
    await modeBoard.click();
    await board.waitFor();
    const snapshot=async(label,expected,totals,total,pageCount)=>{
      assert.equal(await modeBoard.getAttribute('aria-pressed'),'true');
      assert.equal(await modeList.getAttribute('aria-pressed'),'false');
      assert.equal(await table.isVisible(),false);
      assert.equal(await board.getByText('Доска · только просмотр',{exact:true}).isVisible(),true);
      assert.equal(await board.getByText('Карточки текущей страницы. Счётчики — отфильтрованные загруженные задачи.',{exact:true}).isVisible(),true);
      assert.equal(await board.locator('.board-summary').getByText('Показано '+pageCount+' из '+total,{exact:true}).count(),1);
      const groups=[];
      for(let i=0;i<names.length;i++){
        const group=board.getByRole('region',{name:names[i],exact:true});
        assert.equal(await group.getByRole('heading',{name:names[i],exact:true}).isVisible(),true);
        const cards=group.getByRole('listitem');
        const hrefs=await cards.getByRole('link').evaluateAll(nodes=>nodes.map(el=>el.getAttribute('href')));
        const ids=hrefs.map(href=>new URLSearchParams(href.split('?')[1]).get('id'));
        assert.deepEqual(ids,expected[i]);
        assert.equal(await cards.count(),expected[i].length);
        const countText='Показано '+expected[i].length+' из '+totals[i];
        assert.equal(await group.getByText(countText,{exact:true}).isVisible(),true);
        if(!expected[i].length)assert.equal(await group.getByText('На этой странице нет карточек',{exact:true}).isVisible(),true);
        for(const href of hrefs){
          const q=new URLSearchParams(href.split('?')[1]);
          assert.equal(q.get('view'),'board');assert.equal(q.get('open'),'task');
          assert.ok(href.startsWith('#/tasks?'));
          for(const [key,value] of Object.entries(routeFields()))assert.equal(q.get(key),value);
        }
        groups.push({status:names[i],total:totals[i],ids,hrefs,countText});
      }
      assert.equal(await board.getByRole('listitem').count(),pageCount);
      assert.equal(new Set(groups.flatMap(g=>g.ids)).size,pageCount);
      const value={route:routeFields(),groups,total,pageCount,range:await pager.isVisible()?(await pager.innerText()).trim():null};
      await capture(label,value);
      return value;
    };
    const firstPage=await snapshot('board-page1',first,[4,4,4,4,4,4],24,20);
    const card=n=>board.getByRole('listitem').filter({has:page.getByRole('link',{name:title(n),exact:true})});
    assert.equal(await card(1).getByText('Demo assignee',{exact:true}).isVisible(),true);
    assert.equal(await card(2).getByText('Demo role',{exact:true}).isVisible(),true);
    assert.equal(await card(3).getByText('—',{exact:true}).isVisible(),true);
    assert.equal(firstPage.range,'1 из 2');
    await pager.getByRole('button',{name:'Следующая страница'}).click();
    await board.getByRole('link',{name:title(24),exact:true}).waitFor();
    const secondPage=await snapshot('board-page2',second,[4,4,4,4,4,4],24,4);
    assert.equal(secondPage.route.page,'2');assert.equal(secondPage.range,'2 из 2');
    await modeList.click();
    await table.getByText('UI-24',{exact:true}).waitFor();
    const list2={route:routeFields(),ids:await tableIds(),range:(await pager.innerText()).trim()};
    assert.deepEqual(list2.ids,secondList);assert.equal(list2.route.page,'2');assert.equal(list2.route.view,undefined);assert.equal(list2.range,'2 из 2');
    await capture('list-page2',list2);
    await modeBoard.click();
    await board.getByRole('link',{name:title(24),exact:true}).waitFor();
    await snapshot('board-page2-return',second,[4,4,4,4,4,4],24,4);
    await status.selectOption('planned');
    await board.getByRole('link',{name:title(19),exact:true}).waitFor();
    const filtered=await snapshot('board-filtered',planned,[4,0,0,0,0,0],4,4);
    assert.equal(filtered.route.page,undefined);assert.equal(filtered.route.status,'planned');assert.equal(filtered.range,null);
    await status.selectOption('');
    await board.getByRole('link',{name:title(20),exact:true}).waitFor();
    await order.click();
    await board.getByRole('link',{name:title(24),exact:true}).waitFor();
    const created=await snapshot('board-created',sorted,[4,4,4,4,4,4],24,20);
    assert.equal(created.route.order,'created');assert.equal(created.route.status,undefined);assert.equal(created.route.page,undefined);
    assert.equal(await status.inputValue(),'');assert.equal(await order.getAttribute('aria-pressed'),'true');
    await page.setViewportSize({width:390,height:840});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const mobile={viewport:390,scrollWidth:await page.evaluate(()=>document.documentElement.scrollWidth),
      heading:await board.getByRole('heading',{name:'В плане',exact:true}).isVisible(),control:await modeBoard.isVisible(),
      link:await board.getByRole('link',{name:title(19),exact:true}).isVisible()};
    await capture('mobile',mobile);
    await exactAssets();
    await t.test('T4A-READONLY-BOARD',()=>assert.equal(firstPage.pageCount,20));
    await t.test('T4A-PAGE-FILTER-CONTINUITY',()=>{assert.equal(secondPage.pageCount,4);assert.equal(filtered.pageCount,4);assert.equal(created.pageCount,20);assert.ok(mobile.scrollWidth<=mobile.viewport);assert.ok(mobile.heading&&mobile.control&&mobile.link)});
  }finally{
    await context?.close();await browser?.close();
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
    if(dir)await fs.writeFile(path.join(dir,'observations.json'),JSON.stringify(evidence,null,2)+'\n',{flag:'wx'});
  }
});

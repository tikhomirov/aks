import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';

const dist = fileURLToPath(new URL('../../src/aks/ui-dist/', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const sameTitle = 'Одинаковая задача';
const longProjectName = 'SyntheticVeryLongProjectNameWithoutAnySpacesForMobileWrapCheck0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const common = {kind:'code',role:'',assignee:'',revision:1,score:null};
const special = [
  {id:'AAA-1',description:sameTitle,project_code:'AAA',project_name:'Alpha',project_id:'p-aaa',status:'in_progress',created_at:Date.UTC(2024,0,24),updated_at:Date.UTC(2024,1,24),...common},
  {id:'BBB-1',description:sameTitle,project_code:'BBB',project_name:'Beta',project_id:'p-bbb',status:'in_progress',created_at:Date.UTC(2024,0,23),updated_at:Date.UTC(2024,1,23),...common},
  {id:'CCC-1',description:'Код важнее имени',project_code:'CCC',project_name:'Gamma Name',project_id:'p-ccc',status:'done',created_at:Date.UTC(2024,0,22),updated_at:Date.UTC(2024,1,22),...common},
  {id:'DDD-1',description:'Длинное имя проекта',project_code:'',project_name:longProjectName,project_id:'p-ddd',status:'done',created_at:Date.UTC(2024,0,21),updated_at:Date.UTC(2024,1,21),...common},
  {id:'EEE-1',description:'Оба поля пустые',project_code:'',project_name:'',project_id:'p-eee',status:'done',created_at:Date.UTC(2024,0,20),updated_at:Date.UTC(2024,1,20),...common},
  {id:'FFF-1',description:'Оба поля отсутствуют',project_id:'p-fff',status:'done',created_at:Date.UTC(2024,0,19),updated_at:Date.UTC(2024,1,19),...common},
  {id:'GGG-1',description:'Пробельный код и реальное имя',project_code:'   ',project_name:'Whitespace Fallback Name',project_id:'p-ggg',status:'done',created_at:Date.UTC(2024,0,18),updated_at:Date.UTC(2024,1,18),...common},
  {id:'HHH-1',description:'Оба поля из пробелов',project_code:' \t ',project_name:'  \t  ',project_id:'p-hhh',status:'done',created_at:Date.UTC(2024,0,17),updated_at:Date.UTC(2024,1,17),...common},
];
const fillers = Array.from({length:18},(_,i)=>({
  id:'FLR-'+(i+1),description:'Заполнитель '+(i+1),project_code:'FLR',project_name:'Filler Project',project_id:'p-flr',
  status:'done',created_at:Date.UTC(2024,0,16-i),updated_at:Date.UTC(2024,1,16-i),...common,
}));
let taskItems = [...special,...fillers];
const projects = {projects:[
  {id:'p-aaa',name:'Alpha',code:'AAA',path:'',last_seen:0,domains:[],memory:{active:1},tasks:{total:1,byStatus:{in_progress:1}}},
  {id:'p-bbb',name:'Beta',code:'BBB',path:'',last_seen:0,domains:[],memory:{},tasks:{total:1,byStatus:{in_progress:1}}},
  {id:'p-ccc',name:'Gamma Name',code:'CCC',path:'',last_seen:0,domains:[],memory:{},tasks:{total:1,byStatus:{done:1}}},
  {id:'p-ddd',name:'Delta',code:'DDD',path:'',last_seen:0,domains:[],memory:{},tasks:{total:1,byStatus:{done:1}}},
  {id:'p-eee',name:'Epsilon',code:'EEE',path:'',last_seen:0,domains:[],memory:{},tasks:{total:1,byStatus:{done:1}}},
  {id:'p-fff',name:'Phi',code:'FFF',path:'',last_seen:0,domains:[],memory:{},tasks:{total:1,byStatus:{done:1}}},
  {id:'p-flr',name:'Filler Project',code:'FLR',path:'',last_seen:0,domains:[],memory:{},tasks:{total:18,byStatus:{done:18}}},
]};
const overview = {series:[],totals:{projects:projects.projects.length,tasks:26,memories:0,sessions:1,proposed:0},taskStatuses:{},recent:[],days:14};
const expectedPage1 = ['AAA-1','BBB-1','CCC-1','DDD-1','EEE-1','FFF-1','GGG-1','HHH-1',...Array.from({length:12},(_,i)=>'FLR-'+(i+1))];
const expectedPage2 = ['FLR-13','FLR-14','FLR-15','FLR-16','FLR-17','FLR-18'];

async function assetMap(directory, rel=''){
  const files = new Map();
  for(const entry of await fs.readdir(path.join(directory,rel),{withFileTypes:true})){
    const name = path.posix.join(rel,entry.name);
    if(entry.isDirectory()) for(const [k,v] of await assetMap(directory,name)) files.set(k,v);
    else if(entry.isFile()) files.set('/'+name,await fs.readFile(path.join(directory,name)));
  }
  return files;
}
const mime = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.woff2':'font/woff2','.woff':'font/woff'};
const queryOf = href => Object.fromEntries(new URLSearchParams(href.split('?')[1] || ''));

test('T4b project context label in all-projects task list', {timeout:90000}, async t => {
  const assets = await assetMap(dist);
  const evidence = {requests:[],served:{},browserAssets:{},observations:{},failures:[]};
  const json = (res,value)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(value))};
  const server = createServer((req,res)=>{
    const url = new URL(req.url,'http://127.0.0.1');
    const key = url.pathname === '/' ? '/index.html' : url.pathname;
    if(req.method !== 'GET'){evidence.failures.push('unexpected method '+req.method);res.writeHead(405).end();return}
    if(key === '/api/projects'){json(res,projects);return}
    if(key === '/api/overview'){json(res,overview);return}
    if(key === '/api/tasks'){
      const params = Object.fromEntries(url.searchParams);
      evidence.requests.push({path:key,...params});
      const requested = params.project || '';
      const items = requested && requested !== 'all'
        ? taskItems.filter(item=>item.project_code === requested || item.project_id === requested)
        : taskItems;
      json(res,{items});return;
    }
    const bytes = assets.get(key);
    if(!bytes){evidence.failures.push('unexpected path '+key);res.writeHead(404).end();return}
    evidence.served[key] = sha(bytes);
    res.writeHead(200,{'Content-Type':mime[path.extname(key)] || 'application/octet-stream'});res.end(bytes);
  });
  const dir = process.env.AKS_TASKS_CONTEXT_EVIDENCE;
  let browser,context,page;
  try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
    const origin = 'http://127.0.0.1:'+server.address().port;
    browser = await chromium.launch({headless:true,chromiumSandbox:true,timeout:10000});
    evidence.browser = browser.version();
    context = await browser.newContext({viewport:{width:1280,height:800},timezoneId:'UTC'});
    evidence.viewport = {width:1280,height:800};
    await context.route('**/*',route=>{
      const url = new URL(route.request().url());
      if(url.origin !== origin){evidence.failures.push('unexpected non-fixture origin');return route.abort()}
      return route.continue();
    });
    page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror',error=>evidence.failures.push('pageerror '+error.message));
    page.on('requestfailed',request=>evidence.failures.push('failed request '+new URL(request.url()).pathname));
    const responses = [];
    page.on('response',response=>{
      const url = new URL(response.url());
      if(url.origin !== origin || response.status() !== 200){evidence.failures.push('unexpected response '+url.pathname);return}
      if(!url.pathname.startsWith('/api/'))responses.push(response);
    });
    const area = page.locator('main .workspace');
    const table = area.getByRole('table');
    const pager = area.locator('.pager');
    const countText = () => area.locator('.panel-head').filter({has:page.getByRole('heading',{name:'Задачи',exact:true})}).locator('.small').innerText();
    const routeFields = () => Object.fromEntries(new URLSearchParams(new URL(page.url()).hash.split('?')[1] || ''));
    const frames = () => page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const snapshotRows = () => table.locator('tbody tr').evaluateAll(rows=>rows.map(row=>{
      const cells = row.querySelectorAll('td');
      const nameCell = cells[1];
      const link = nameCell?.querySelector('a');
      const extras = nameCell ? [...nameCell.children].filter(el=>el !== link) : [];
      const visible = el=>{
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
      };
      const label = extras.map(el=>el.textContent.trim()).filter(Boolean).join(' | ') || null;
      return {
        id:cells[0]?.textContent?.trim() || '',
        linkText:link?.textContent?.trim() || '',
        linkHref:link?.getAttribute('href') || '',
        linkVisible:!!link && visible(link),
        label,
        labelVisible:extras.some(visible),
        labelFits:extras.every(el=>el.scrollWidth <= el.clientWidth + 1),
        cellFits:!!nameCell && nameCell.scrollWidth <= nameCell.clientWidth + 1,
        extraCount:extras.length,
      };
    }));
    const byId = rows => Object.fromEntries(rows.map(row=>[row.id,row]));
    const capture = async (label,value)=>{
      evidence.observations[label] = value;
      if(dir) await page.screenshot({path:path.join(dir,label+'.png'),timeout:5000,fullPage:true});
    };

    await page.goto(origin+'/#/tasks?order=created',{waitUntil:'networkidle',timeout:10000});
    await table.getByText('AAA-1',{exact:true}).waitFor();
    let rows = await snapshotRows();
    let map = byId(rows);
    await capture('initial-all',{route:routeFields(),count:await countText(),ids:rows.map(r=>r.id),labels:Object.fromEntries(rows.map(r=>[r.id,r.label]))});
    assert.equal(rows.length,20,'first page must contain 20 rows');
    assert.deepEqual(rows.map(r=>r.id),expectedPage1,'IDs and created order must be preserved');
    assert.equal(await countText(),'26','filtered task count must remain 26');
    assert.equal(map['AAA-1'].label,'AAA','AAA-1 must show code AAA');
    assert.equal(map['AAA-1'].labelVisible,true,'AAA-1 context label must be visible');
    assert.equal(map['BBB-1'].label,'BBB','BBB-1 must show code BBB');
    assert.equal(map['BBB-1'].labelVisible,true,'BBB-1 context label must be visible');
    assert.equal(map['CCC-1'].label,'CCC','code must take precedence over project_name');
    assert.equal(map['DDD-1'].label,longProjectName,'empty code must fall back to project_name');
    assert.equal(map['EEE-1'].label,null,'empty code and name must show no label');
    assert.equal(map['EEE-1'].extraCount,0,'no empty label element for empty code and name');
    assert.equal(map['FFF-1'].label,null,'missing code and name must show no label');
    assert.equal(map['FFF-1'].extraCount,0,'no empty label element for missing code and name');
    assert.equal(map['GGG-1'].label,'Whitespace Fallback Name','whitespace code must fall back to real project_name');
    assert.equal(map['GGG-1'].labelVisible,true,'whitespace code fallback label must be visible');
    assert.equal(map['HHH-1'].label,null,'whitespace-only code and name must show no label');
    assert.equal(map['HHH-1'].extraCount,0,'no label element for whitespace-only code and name');
    assert.equal(map['AAA-1'].linkText,sameTitle,'link text must remain task description');
    assert.equal(map['BBB-1'].linkText,sameTitle,'link text must remain task description');
    assert.notEqual(map['AAA-1'].linkHref,map['BBB-1'].linkHref,'same-name tasks must keep distinct detail links');
    assert.deepEqual(queryOf(map['AAA-1'].linkHref),{order:'created',open:'task',id:'AAA-1'});
    assert.deepEqual(queryOf(map['BBB-1'].linkHref),{order:'created',open:'task',id:'BBB-1'});
    assert.ok(map['AAA-1'].linkHref.startsWith('#/tasks?'),'task link must keep the tasks route');
    assert.deepEqual(routeFields(),{order:'created'});

    await area.getByRole('button',{name:'Доска',exact:true}).click();
    await area.getByRole('region',{name:'Доска задач',exact:true}).waitFor();
    assert.equal(await area.getByRole('button',{name:'Доска',exact:true}).getAttribute('aria-pressed'),'true');
    assert.deepEqual(routeFields(),{order:'created',view:'board'});
    await area.getByRole('button',{name:'Список',exact:true}).click();
    await table.getByText('AAA-1',{exact:true}).waitFor();
    assert.deepEqual(routeFields(),{order:'created'});
    assert.equal(byId(await snapshotRows())['AAA-1'].label,'AAA','board toggle must keep context label');

    await pager.getByRole('button',{name:'Следующая страница'}).click();
    await table.getByText('FLR-18',{exact:true}).waitFor();
    rows = await snapshotRows();
    await capture('page2',{route:routeFields(),ids:rows.map(r=>r.id),links:rows.map(r=>r.linkHref)});
    assert.deepEqual(rows.map(r=>r.id),expectedPage2,'page 2 IDs must be preserved');
    assert.equal(routeFields().page,'2');
    assert.deepEqual(queryOf(rows[0].linkHref),{order:'created',page:'2',open:'task',id:'FLR-13'});
    await pager.getByRole('button',{name:'Предыдущая страница'}).click();
    await table.getByText('AAA-1',{exact:true}).waitFor();

    const status = area.getByRole('combobox',{name:'Статус задачи'});
    await status.selectOption('in_progress');
    await page.waitForFunction(()=>document.querySelectorAll('main table tbody tr').length === 2);
    rows = await snapshotRows();
    map = byId(rows);
    await capture('filtered',{route:routeFields(),count:await countText(),ids:rows.map(r=>r.id),labels:Object.fromEntries(rows.map(r=>[r.id,r.label]))});
    assert.deepEqual(rows.map(r=>r.id),['AAA-1','BBB-1'],'filter must preserve matching rows in order');
    assert.equal(await countText(),'2','filter count must reflect filtered rows');
    assert.equal(map['AAA-1'].label,'AAA');
    assert.equal(map['BBB-1'].label,'BBB');
    assert.deepEqual(queryOf(map['AAA-1'].linkHref),{order:'created',status:'in_progress',open:'task',id:'AAA-1'});
    assert.equal(routeFields().status,'in_progress');
    assert.equal(routeFields().page,undefined);
    await status.selectOption('');
    await page.waitForFunction(()=>document.querySelectorAll('main table tbody tr').length === 20);
    await table.getByText('AAA-1',{exact:true}).waitFor();
    assert.equal(await countText(),'26');

    await page.setViewportSize({width:390,height:840});
    await frames();
    rows = await snapshotRows();
    map = byId(rows);
    const mobile = {
      viewport:390,
      scrollWidth:await page.evaluate(()=>document.documentElement.scrollWidth),
      labelVisible:map['DDD-1'].labelVisible,
      labelFits:map['DDD-1'].labelFits,
      cellFits:map['DDD-1'].cellFits,
      linkVisible:map['DDD-1'].linkVisible,
      label:map['DDD-1'].label,
    };
    await capture('mobile-long-name',mobile);
    assert.equal(mobile.scrollWidth,390,'390px page must not overflow horizontally');
    assert.equal(mobile.labelVisible,true,'long project name must remain visible at 390px');
    assert.equal(mobile.labelFits,true,'long project name must wrap inside its label at 390px');
    assert.equal(mobile.cellFits,true,'long project name must wrap inside the title cell at 390px');
    assert.equal(mobile.linkVisible,true,'task link must remain visible at 390px');
    assert.equal(mobile.label,longProjectName);
    await page.setViewportSize({width:1280,height:800});

    await page.goto(origin+'/#/tasks?project=AAA&order=created',{waitUntil:'networkidle',timeout:10000});
    await table.getByText('AAA-1',{exact:true}).waitFor();
    rows = await snapshotRows();
    map = byId(rows);
    await capture('scoped-project',{route:routeFields(),count:await countText(),ids:rows.map(r=>r.id),row:map['AAA-1']});
    assert.deepEqual(rows.map(r=>r.id),['AAA-1'],'scoped project must show only its tasks');
    assert.equal(map['AAA-1'].label,null,'scoped project must not show extra context label');
    assert.equal(map['AAA-1'].extraCount,0,'scoped project must not render extra label element');
    assert.equal(await page.getByText('Проект не найден',{exact:true}).count(),0);
    assert.deepEqual(queryOf(map['AAA-1'].linkHref),{project:'AAA',order:'created',open:'task',id:'AAA-1'});

    await page.goto(origin+'/#/tasks?order=created',{waitUntil:'networkidle',timeout:10000});
    await table.getByText('AAA-1',{exact:true}).waitFor();
    taskItems = [];
    const refreshed = page.waitForResponse(response=>new URL(response.url()).pathname === '/api/tasks' && response.status() === 200);
    await page.getByRole('button',{name:'Обновить данные',exact:true}).click();
    await refreshed;
    await area.getByText('Подходящих задач пока нет',{exact:true}).waitFor();
    await page.waitForFunction(()=>document.querySelectorAll('main table tbody tr').length === 0);
    const empty = {
      route:routeFields(),
      count:await countText(),
      rows:await table.locator('tbody tr').count(),
      labels:await table.locator('tbody small').count(),
      emptyVisible:await area.getByText('Подходящих задач пока нет',{exact:true}).isVisible(),
    };
    await capture('empty',empty);
    assert.equal(empty.rows,0,'empty API response must remove all rows');
    assert.equal(empty.labels,0,'empty API response must not leave phantom labels');
    assert.equal(empty.count,'0','empty API response must show zero count');
    assert.equal(empty.emptyVisible,true,'empty state must be visible');

    for(const response of responses){
      const pathname = new URL(response.url()).pathname;
      const key = pathname === '/' ? '/index.html' : pathname;
      evidence.browserAssets[key] = sha(await response.body());
    }
    assert.ok(evidence.browserAssets['/index.html']);
    assert.ok(Object.keys(evidence.browserAssets).some(k=>k.endsWith('.js')));
    assert.deepEqual(evidence.browserAssets,evidence.served);
    for(const [key,hash] of Object.entries(evidence.served)) assert.equal(hash,sha(assets.get(key)));
    assert.deepEqual(evidence.failures,[]);

    await t.test('T4B-CONTEXT-LABELS',()=>{
      assert.deepEqual(evidence.observations['initial-all'].labels['AAA-1'],'AAA');
      assert.deepEqual(evidence.observations['initial-all'].labels['BBB-1'],'BBB');
      assert.deepEqual(evidence.observations['initial-all'].labels['CCC-1'],'CCC');
      assert.deepEqual(evidence.observations['initial-all'].labels['DDD-1'],longProjectName);
      assert.equal(evidence.observations['initial-all'].labels['EEE-1'],null);
      assert.equal(evidence.observations['initial-all'].labels['FFF-1'],null);
      assert.equal(evidence.observations['initial-all'].labels['GGG-1'],'Whitespace Fallback Name');
      assert.equal(evidence.observations['initial-all'].labels['HHH-1'],null);
    });
    await t.test('T4B-SCOPE-EMPTY-MOBILE',()=>{
      assert.equal(evidence.observations['scoped-project'].row.label,null);
      assert.equal(evidence.observations.empty.labels,0);
      assert.equal(evidence.observations['mobile-long-name'].scrollWidth,390);
      assert.equal(evidence.observations['mobile-long-name'].linkVisible,true);
    });
  }finally{
    await context?.close();
    await browser?.close();
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
    if(dir) await fs.writeFile(path.join(dir,'observations.json'),JSON.stringify(evidence,null,2)+'\n',{flag:'wx'});
  }
});

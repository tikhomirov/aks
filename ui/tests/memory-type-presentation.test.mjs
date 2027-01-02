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
const groups=[
  {label:'Основные',options:[['fact','Факт'],['decision','Решение'],['rule','Правило'],['preference','Предпочтение']]},
  {label:'Дополнительные',options:[['feedback','Обратная связь'],['lesson','Урок'],['negative','Ограничение'],['reference','Справка'],['state','Состояние']]},
];
const definitions={
  fact:'Устойчивое обстоятельство, зафиксированное как факт.',
  decision:'Уже принятый выбор.',
  rule:'Обязательное правило работы.',
  preference:'Желаемый, но не обязательный вариант.',
  feedback:'Отзыв или корректировка работы.',
  lesson:'Вывод из полученного опыта.',
  negative:'Ограничение или неудачный подход.',
  reference:'Справочная информация или источник.',
  state:'Текущее, обычно временное состояние.',
};
const disclaimer='Тип не определяет статус, достоверность или полномочия.';
const values=groups.flatMap(g=>g.options.map(([value])=>value));
const projects={projects:[{id:'ui-project',name:'Demo',code:'AAA',path:'',last_seen:0,domains:[],memory:{},tasks:{total:0,byStatus:{}}}]};
const overview={series:[],totals:{projects:1,tasks:0,memories:2,sessions:0,proposed:0},taskStatuses:{},recent:[],days:14};
const rows=[
  {id:1,title:'Synthetic memory fact',body:'Synthetic fixture fact',type:'fact',scope:'global',status:'active',updated_at:1},
  {id:2,title:'Synthetic memory rule',body:'Synthetic fixture rule',type:'rule',scope:'global',status:'active',updated_at:1},
];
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

test('M2c ordinary Memory type presentation', {timeout:60000},async t=>{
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
      evidence.requests.push({kind:'memory',...params});
      if(!['', 'rule'].includes(params.type||'')||params.project!=='all'||params.status!=='active'||params.offset!=='0'||params.q||params.scope){
        evidence.failures.push('unexpected memory fixture params');res.writeHead(400).end();return;
      }
      const items=params.type?rows.filter(r=>r.type===params.type):rows;
      json(res,{items,total:items.length});return;
    }
    const bytes=assets.get(key);
    if(!bytes){evidence.failures.push('unexpected path '+key);res.writeHead(404).end();return}
    evidence.served[key]=sha(bytes);
    res.writeHead(200,{'Content-Type':mime[path.extname(key)]||'application/octet-stream'});res.end(bytes);
  });
  const dir=process.env.AKS_M2C_EVIDENCE;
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
    const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const typeSelect=()=>area.getByRole('combobox',{name:'Тип записи',exact:true});
    const snapshotGroups=select=>select.evaluate(el=>({
      tag:el.tagName, multiple:el.multiple,
      all:Array.from(el.children).filter(node=>node.tagName==='OPTION').map(opt=>[opt.value,opt.textContent.trim()]),
      groups:Array.from(el.children).filter(node=>node.tagName==='OPTGROUP').map(group=>({
        label:group.label, options:Array.from(group.children).map(opt=>[opt.value,opt.textContent.trim()]),
      })),
      values:Array.from(el.options).map(opt=>opt.value),
    }));
    const assertGroups=(actual,all)=>{
      assert.equal(actual.tag,'SELECT');assert.equal(actual.multiple,false);
      assert.deepEqual(actual.all,all?[['','Все типы']]:[]);
      assert.deepEqual(actual.groups,groups);
      assert.deepEqual(actual.values,all?['',...values]:values);
      assert.equal(new Set(actual.values).size,actual.values.length);
    };
    const screenshot=async name=>{if(dir)await page.screenshot({path:path.join(dir,name+'.png'),timeout:5000})};
    const waitMemory=title=>area.getByRole('link',{name:title,exact:true}).waitFor();
    await page.goto(origin+'/#/memory',{waitUntil:'networkidle',timeout:10000});
    await waitMemory(rows[0].title);
    const list=typeSelect();
    evidence.observations.list={groups:await snapshotGroups(list),value:await list.inputValue()};
    assertGroups(evidence.observations.list.groups,true);
    assert.equal(evidence.observations.list.value,'');
    await list.selectOption('rule');
    await page.waitForFunction(()=>!Array.from(document.querySelectorAll('main .workspace .row-link')).some(el=>el.textContent.trim()==='Synthetic memory fact'));
    await waitMemory(rows[1].title);
    assert.equal(await list.inputValue(),'rule');
    assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]||'').get('type'),'rule');
    await list.selectOption('');
    await waitMemory(rows[0].title);
    assert.equal(await list.inputValue(),'');
    assert.deepEqual(evidence.requests.map(r=>r.type||''),['','rule','']);
    await screenshot('list-types');
    await t.test('M2C-LIST-NATIVE-TYPE-GROUPS',()=>{
      assertGroups(evidence.observations.list.groups,true);
      assert.equal(evidence.observations.list.value,'');
      assert.deepEqual(evidence.requests.map(r=>r.type||''),['','rule','']);
    });

    await area.getByRole('link',{name:'Новая запись',exact:true}).click();
    await area.getByRole('heading',{name:'Новая запись в памяти',exact:true}).waitFor();
    const create=typeSelect();
    const help=area.locator('#memory-type-help');
    const helpSnapshot=async()=>{
      await frames();
      return {
        value:await create.inputValue(), name:await create.getAttribute('aria-labelledby'),
        description:await create.getAttribute('aria-describedby'),
        labelText:await area.locator('#memory-type-label').innerText(),
        visible:await help.isVisible(), text:(await help.innerText()).trim(),
        nameMatches:await typeSelect().count(),
      };
    };
    const assertHelp=(actual,value)=>{
      assert.equal(actual.value,value);assert.equal(actual.name,'memory-type-label');
      assert.equal(actual.description,'memory-type-help');assert.equal(actual.labelText,'Тип записи');
      assert.equal(actual.visible,true);assert.equal(actual.nameMatches,1);
      assert.equal(actual.text,definitions[value]+' '+disclaimer);
    };
    evidence.observations.create={groups:await snapshotGroups(create),default:await helpSnapshot()};
    assertGroups(evidence.observations.create.groups,false);
    assertHelp(evidence.observations.create.default,'fact');
    await screenshot('create-default');
    await t.test('M2C-CREATE-NATIVE-GROUPS-AND-DEFAULT',()=>{
      assertGroups(evidence.observations.create.groups,false);
      assertHelp(evidence.observations.create.default,'fact');
    });
    const descriptions={};
    for(const value of values){
      await create.selectOption(value);
      descriptions[value]=await helpSnapshot();
      assertHelp(descriptions[value],value);
    }
    evidence.observations.descriptions=descriptions;
    await screenshot('create-state-help');
    await t.test('M2C-CREATE-DYNAMIC-ACCESSIBLE-HELP',()=>{
      for(const value of values)assertHelp(descriptions[value],value);
    });

    await create.focus();
    await create.press('Home');
    const keyboardHome=await helpSnapshot();
    assertHelp(keyboardHome,'fact');
    assert.equal(await create.evaluate(el=>document.activeElement===el),true);
    await create.press('End');
    const keyboardEnd=await helpSnapshot();
    assertHelp(keyboardEnd,'state');
    assert.equal(await create.evaluate(el=>document.activeElement===el),true);
    evidence.observations.keyboard={Home:keyboardHome,End:keyboardEnd};
    await t.test('M2C-CREATE-KEYBOARD-HELP',()=>{
      assertHelp(keyboardHome,'fact');assertHelp(keyboardEnd,'state');
    });

    assert.deepEqual(evidence.requests.map(r=>r.type||''),['','rule','']);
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

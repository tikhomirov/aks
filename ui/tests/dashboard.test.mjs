import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fixture } from './fixture.mjs';

async function start(t, seed = false, expectedResponseError = () => false) {
  const ui = await fixture({ seed });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await ui.cleanup(); } });
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 980 } });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => {
    if (m.type() === 'error' && !(m.text().includes('503 (Service Unavailable)') &&
        expectedResponseError(m.location().url, 503))) errors.push(m.text().slice(0,200));
  });
  page.on('response', r => { if (r.status() >= 400 && !expectedResponseError(r.url(),r.status())) errors.push(r.url() + ' HTTP ' + r.status()); });
  t.after(() => assert.deepEqual(errors, []));
  const go = async route => {
    await page.goto(ui.url + '/embed#/' + route);
    await page.waitForLoadState('networkidle');
    assert.equal(await page.locator('[role="alert"]').count(), 0, route);
  };
  return {
    go, ui, page,
    button: name => page.getByRole('button', { name, exact:true }),
    link: name => page.getByRole('link',{ name, exact:true }),
  };
}

test('tasks and project memory can be created, reviewed and changed through the built app', async t => {
  const { go, page, button, link } = await start(t);
  await go('overview');
  await page.locator('header').getByRole('link',{ name:'Создать' }).click();
  await button('Продолжить').click();
  await page.locator('[name=project]').selectOption('p_AKS');
  await button('Документация').click();
  await page.locator('[name=description]').fill('Проверить руководство');
  await button('Продолжить').click();
  await button('Создать задачу').click();
  await link('Открыть задачу').click();
  await page.getByRole('heading', {name:'Проверить руководство'}).waitFor();
  await button('Назначить').click();
  await page.locator('[name=assignee]').fill('Reviewer');
  await button('Сохранить').click();
  await button('Reviewer').waitFor();
  await page.locator('[name=comment]').fill('Нужны примеры');
  await button('Добавить комментарий').click();
  await page.getByText('Нужны примеры',{exact:true}).waitFor();
  await button('Завершить').click();
  await button('Подтвердить').click();
  await page.locator('.status[data-status=done]').waitFor();
  await link('Память').click();
  await link('Новая запись').click();
  await page.locator('[name=title]').fill('Тестовая запись');
  await page.locator('[name=text]').fill('Важное соглашение');
  await button('На проверку').click();
  await button('Продолжить').click();
  await button('Сохранить запись').click();
  await link('Открыть запись').click();
  await button('Принять').click();
  await page.locator('.status[data-status=active]').waitFor();
  await page.keyboard.press('Control+k');
  await page.locator('dialog[open] [name=search]').fill('соглашение');
  await page.locator('dialog[open] a').filter({hasText:'Тестовая запись'}).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({state:'hidden'});
});

test('project settings require confirmation and theme persists', async t => {
  const { go,page,button,ui } = await start(t);
  await go('settings?project=AKS');
  await button('Тёмная').click();
  await page.reload();
  await page.locator('html[data-theme=dark]').waitFor();
  const status = async (target) => (await (await fetch(ui.url+'/api/modules?project='+target)).json()).modules.tasks.active;
  await button('Выключить «Задачи»').click();
  await button('Применить').waitFor();
  assert.equal(await status('AKS'),true);
  await button('Применить').click();
  await button('Включить «Задачи»').waitFor();
  assert.equal(await status('AKS'),false);
  assert.equal(await status('WEB'),true);
});

test('recent activity hides stale rows while a new event filter loads', async t => {
  const { go, page } = await start(t,true);
  await go('overview');
  assert.equal(await page.locator('tbody tr').count(), 12);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/overview?**', async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('event') === 'memory') {
      await gate;
    }
    await route.continue();
  });
  const isMemoryRequest = r => r.url().includes('/api/overview?') &&
    new URL(r.url()).searchParams.get('event') === 'memory';
  const seen = page.waitForRequest(isMemoryRequest);
  const response = page.waitForResponse(r => isMemoryRequest(r) && r.ok());
  try {
    await page.locator('.segments').getByRole('button',{name:'Память'}).click();
    await seen;
    await page.locator('.segments button[aria-pressed=true]').filter({hasText:'Память'}).waitFor();
    assert.equal(await page.locator('tbody tr').count(), 0, 'old mixed feed must not be presented as complete memory feed');
    await page.getByText('Загрузка…',{exact:true}).waitFor();
  } finally { release(); await response; }
  await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 12);
});

function matchesOverview(raw, project, days) {
  const url = new URL(raw, 'http://localhost');
  return url.pathname === '/api/overview' && url.searchParams.get('project') === project &&
    url.searchParams.get('days') === days;
}

async function assertPendingOverview(page) {
  await page.getByText('Загрузка…',{exact:true}).waitFor();
  assert.equal(await page.locator('.metrics .metric').count(), 0, 'old KPI visible');
  assert.equal(await page.locator('.plot,.ring,.legend,tbody tr').count(), 0, 'old chart or recent data visible');
  assert.equal(await page.getByRole('button',{name:'Скачать активность'}).count(), 0);
  assert.equal(await page.getByRole('button',{name:'Скачать события'}).count(), 0);
}

test('overview hides wrong project and period data and CSV until matching response', async t => {
  const { go, page, button } = await start(t,true);
  await go('overview');
  const metrics = () => page.locator('.metrics .metric strong').allTextContents();
  assert.equal((await metrics())[0], '8');
  await button('Столбцы').click();
  await page.locator('.plot rect').first().waitFor();
  for (const [days, change] of [['14',()=>page.locator('aside select').selectOption('AKS')],
    ['7',()=>page.getByLabel('Период активности').selectOption('7')]]) {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const matcher = request => matchesOverview(request.url(),'AKS',days);
    await page.route('**/api/overview?**',async route => {
      if (matcher(route.request())) await gate;
      await route.continue();
    });
    const seen = page.waitForRequest(matcher);
    const response = page.waitForResponse(r => matcher(r) && r.ok());
    try {
      await change();
      await seen;
      await assertPendingOverview(page);
    } finally { release(); await response; }
    await page.locator('.metrics .metric strong').first().waitFor();
    assert.deepEqual(await metrics(), ['1','17','8','35']);
    assert.equal(await page.getByLabel('Период активности').inputValue(),days);
    if (await button('Столбцы').count()) await button('Столбцы').click();
    await page.waitForFunction(count => document.querySelectorAll('.plot rect').length === count, 3 * Number(days));
    await page.getByRole('button',{name:'Скачать активность'}).waitFor();
    await page.unroute('**/api/overview?**');
  }
});

test('overview failed scope response shows error and safe retry, not stale data', async t => {
  const expectedError = (url,status) => status === 503 && matchesOverview(url,'AKS','14');
  const { go,page,button } = await start(t,true,expectedError);
  await go('overview');
  let attempts = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const matcher = request => matchesOverview(request.url(),'AKS','14');
  await page.route('**/api/overview?**',async route => {
    if (!matcher(route.request())) return route.continue();
    if (++attempts === 1) return route.fulfill({status:503,contentType:'application/json',
      body:JSON.stringify({error:'Synthetic retry'})});
    await gate;
    await route.continue();
  });
  try {
    const first = page.waitForResponse(r => matcher(r) && r.status() === 503);
    await page.locator('aside select').selectOption('AKS');
    await first;
    await page.getByRole('alert').filter({hasText:'Synthetic retry'}).waitFor();
    assert.equal(await page.locator('.metrics .metric,.plot,tbody tr,.skeleton').count(),0);
    assert.equal(await page.getByRole('button',{name:'Скачать активность'}).count(),0);
    assert.equal(await page.getByRole('button',{name:'Скачать события'}).count(),0);
    const seen = page.waitForRequest(matcher);
    const response = page.waitForResponse(r => matcher(r) && r.ok());
    try {
      await button('Повторить').click();
      await seen;
      await assertPendingOverview(page);
    } finally { release(); await response; }
    await page.locator('.metrics .metric strong').first().waitFor();
    assert.equal(attempts,2);
    assert.equal(await page.getByRole('alert').count(),0);
    assert.equal(await page.locator('.skeleton').count(),0);
    await page.getByRole('button',{name:'Скачать активность'}).waitFor();
  } finally { release(); }
});

test('dashboard, filters, keyboard and project switching work at different viewport sizes', async t => {
  const { go,page,button } = await start(t,true);
  await go('overview');
  await page.getByLabel('Период активности').selectOption('7');
  await page.waitForSelector('.tick:nth-of-type(7)');
  await button('Столбцы').click();
  await page.locator('.plot rect').first().waitFor();
  await page.locator('aside select').selectOption('AKS');
  await page.waitForURL(/project=AKS/);
  await page.locator('.scope').waitFor();
  await page.locator('aside select').selectOption('all');
  await page.waitForURL(url => !url.hash.includes('project='));
  const memoryResponse = page.waitForResponse(r => r.url().includes('/api/overview?') &&
    new URL(r.url()).searchParams.get('event') === 'memory' &&
    new URL(r.url()).searchParams.get('project') === 'all' && r.ok());
  await page.locator('.segments').getByRole('button',{name:'Память'}).click();
  await memoryResponse;
  await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 12);
  assert.equal(await page.locator('tbody tr').count(), 12);
  await page.locator('tbody tr .row-link').first().click();
  await page.locator('dl').waitFor();
  await page.goBack();
  await page.locator('.plot').waitFor();
  await go('tasks?status=blocked');
  await page.locator('tbody tr .row-link').first().waitFor();
  assert.equal(await page.locator('tbody tr .status:not([data-status=blocked])').count(), 0);
  for (const width of [390,768,1280,1920]) {
    await page.setViewportSize({width,height:840});
    for (const name of ['overview','tasks','projects','memory','history','skills','graph','strategy','settings','integrations','diagnostics','create']) {
      await go(name);
      const metrics = await page.evaluate(() => [document.documentElement.scrollWidth, document.querySelectorAll('main .panel').length]);
      assert.equal(metrics[0],width,name+' overflows at '+width);
      assert.ok(metrics[1] > 0,name+' did not render');
    }
    if (width < 900) {
      await button('Меню').click();
      await page.locator('dialog[open] nav a').first().click();
      await page.locator('.plot').waitFor();
    }
  }
});

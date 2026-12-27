import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openMemory, readStoredConfig, updateConfig } from '../../src/aks/db.mjs';
import { registerProject } from '../../src/aks/modules/projects/index.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { startUi } from '../../src/aks/ui.mjs';

async function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-ui-modules-'));
  const previous = process.env.AKS_BB_HOME;
  process.env.AKS_BB_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.AKS_BB_HOME;
    else process.env.AKS_BB_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const p = paths({ home: path.join(home, 'aks') });
  const ui = await startUi({ p, port: 0, quiet: true, cwd: home });
  t.after(() => ui.close());
  const db = openMemory({ p });
  try {
    registerProject(db, { id: 'p_first', code: 'UXA', path: path.join(home, 'first') });
    registerProject(db, { id: 'p_other', code: 'UXB', path: path.join(home, 'second') });
  } finally {
    db.close();
  }
  updateConfig(p, config => ({ ...config, otherSetting: 'keep-this-private' }));
  const base = ui.url + '/api/modules';
  const request = async (url, options, status) => {
    const res = await fetch(url, options);
    const payload = await res.json();
    assert.equal(res.status, status, JSON.stringify(payload));
    assert.doesNotMatch(JSON.stringify(payload), /keep-this-private/);
    return payload;
  };
  const get = (project, status = 200) =>
    request(project ? base + '?project=' + encodeURIComponent(project) : base, {}, status);
  const post = (body, status = 200, headers = {}) => request(base, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }, status);
  return { p, home, get, post, stored: () => fs.readFileSync(p.configFile, 'utf8') };
}

test('global module preview shows the plan, apply reconciles managed links, reset restores defaults', async (t) => {
  const { p, home, get, post, stored } = await fixture(t);
  const link = path.join(home, '.agents', 'skills', 'example');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(p.activeSkillsDir, link, 'dir');
  const initial = await get();
  assert.equal(initial.scope, 'global');
  assert.equal(initial.project, null);
  assert.equal(initial.profile, 'Legacy');
  assert.ok(initial.profiles.includes('Minimal'));
  const saved = stored();
  const change = { project: 'all', action: 'profile', value: 'Minimal' };
  const plan = await post(change);
  assert.equal(plan.preview, true);
  assert.equal(plan.before.profile, 'Legacy');
  assert.equal(plan.after.profile, 'Minimal');
  assert.match(plan.warning, /ссылки/);
  assert.ok(plan.changed.includes('skills'));
  assert.equal(plan.after.modules.skills.active, false);
  assert.equal(plan.after.tools.length, 3);
  assert.equal(stored(), saved);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  const result = await post({ ...change, preview: false });
  assert.equal(result.ok, true);
  assert.equal(result.preview, false);
  assert.deepEqual(result.after, plan.after);
  assert.equal(fs.lstatSync(link, { throwIfNoEntry: false }), undefined);
  assert.equal((await get('all')).profile, 'Minimal');
  assert.equal((await get('UXA')).modules.skills.source, 'global');
  fs.symlinkSync(p.activeSkillsDir, link, 'dir');
  const unrelated = await post({ project: 'all', action: 'disable', value: 'analytics', preview: false });
  assert.equal(unrelated.warning, undefined);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  const retry = await post({ project: 'all', action: 'disable', value: 'skills', preview: false });
  assert.match(retry.warning, /ссылки/);
  assert.equal(fs.lstatSync(link, { throwIfNoEntry: false }), undefined);
  await post({ project: 'all', action: 'reset', preview: false });
  assert.deepEqual(await get(), initial);
  assert.equal(readStoredConfig(p).otherSetting, 'keep-this-private');
});

test('link failure reports that settings have already been saved', async (t) => {
  const { home, get, post } = await fixture(t);
  fs.mkdirSync(path.join(home, '.agents'));
  fs.writeFileSync(path.join(home, '.agents', 'skills'), 'existing file');
  const result = await post({ project: 'all', action: 'disable', value: 'skills', preview: false }, 400);
  assert.match(result.error, /Настройки сохранены/);
  assert.equal((await get()).modules.skills.active, false);
});

test('project settings inherit global config, preview transitive dependencies and reset one override', async (t) => {
  const { get, post, stored } = await fixture(t);
  await post({ project: 'all', action: 'profile', value: 'Minimal', preview: false });
  const original = stored();
  const enable = { project: 'uxa', action: 'enable', value: 'cycles' };
  const plan = await post({ ...enable, preview: true });
  assert.equal(plan.project, 'p_first');
  assert.equal(plan.scope, 'project');
  assert.equal(plan.after.modules.tasks.active, true);
  assert.ok(plan.changed.includes('tasks'));
  assert.equal(plan.after.modules.memory.source, 'global');
  assert.equal(stored(), original);
  await post({ ...enable, preview: false });
  assert.equal((await get('p_first')).modules.cycles.active, true);
  assert.equal((await get('UXB')).modules.cycles.active, false);
  assert.equal((await get('all')).modules.cycles.active, false);
  const disable = { project: 'UXA', action: 'disable', value: 'tasks', preview: false };
  const suspended = await post(disable);
  assert.equal(suspended.after.modules.cycles.active, false);
  assert.ok(suspended.after.modules.cycles.blockedBy.length);
  assert.ok(suspended.changed.includes('cycles'));
  const restored = await post({ ...disable, action: 'reset' });
  assert.equal(restored.after.modules.tasks.source, 'global');
  assert.equal(restored.after.modules.tasks.active, false);
  await post({ project: 'UXA', action: 'reset', preview: false });
  assert.equal((await get('p_first')).profile, 'Minimal');
});

test('invalid actions or targets never write config or silently select the global scope', async (t) => {
  const { get, post, stored } = await fixture(t);
  const saved = stored();
  const request = { project: 'all', action: 'disable', value: 'tasks', preview: false };
  await get('unknown', 400);
  await post(request, 403, { origin: 'https://example.org' });
  await post(request, 415, { 'content-type': 'text/plain' });
  for (const bad of [
    { project: undefined }, { project: '' }, { project: 'unknown' }, { project: ['UXA'] },
    { preview: 'false' }, { action: 'delete' }, { action: 'profile', value: 'Legacy' },
    { action: 'reset', value: '' }, { value: 'unregistered' }, { value: undefined },
    { global: true }, { args: ['reset'] },
  ]) {
    await post({ ...request, ...bad }, 400);
  }
  assert.equal(stored(), saved);
});

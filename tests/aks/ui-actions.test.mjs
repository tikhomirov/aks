import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openMemory, updateConfig } from '../../src/aks/db.mjs';
import { registerProject } from '../../src/aks/modules/projects/index.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { startUi } from '../../src/aks/ui.mjs';

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-ui-actions-'));
  const p = paths({ home: path.join(root, 'home') });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ui = await startUi({ p, port: 0, quiet: true, cwd: root });
  t.after(() => ui.close());
  const db = openMemory({ p });
  try {
    for (const code of ['UXA', 'UXB']) {
      const dir = path.join(root, code);
      fs.mkdirSync(dir);
      registerProject(db, { code, id: 'project-' + code, path: dir });
    }
  } finally {
    db.close();
  }
  const post = async (route, body, expectedStatus, headers = {}) => {
    const response = await fetch(ui.url + '/api/' + route, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (expectedStatus) {
      assert.equal(response.status, expectedStatus, JSON.stringify(result));
      assert.ok(result.error);
    } else {
      assert.ok(response.ok, JSON.stringify(result));
    }
    return result;
  };
  const mirror = () => fs.readFileSync(path.join(root, 'UXA', '.ai', 'TASKS.md'), 'utf8');
  return { p, post, mirror, dir: path.join(root, 'UXA') };
}

test('task writes issue IDs through AKS, enforce project boundaries and refresh the mirror', async (t) => {
  const { post, mirror } = await fixture(t);
  const { task } = await post('tasks', { project: 'project-UXA', description: ' Review docs ', kind: 'docs' });
  assert.equal(task.id, 'UXA-1');
  assert.equal(task.status, 'in_progress');
  assert.equal(task.description, 'Review docs');
  assert.match(mirror(), /UXA-1.*Review docs/);
  const route = 'tasks/UXA-1/status';
  const project = 'UXA';
  await post(route, { project: 'UXB', status: 'cancelled' }, 400);
  await post(route, { project, status: 'not_done' }, 400);
  await post(route, { project, status: 'invalid' }, 400);
  const blocked = await post(route, { project, status: 'blocked', expectedRevision: task.revision });
  assert.equal(blocked.task.status, 'blocked');
  await post(route, { project, status: 'cancelled', expectedRevision: task.revision }, 400);
  assert.match(mirror(), /blocked/);
  const resumed = await post(route, { project, status: 'in_progress' });
  assert.equal(resumed.task.status, 'in_progress');
  const done = await post(route, { project, status: 'done' });
  assert.equal(done.task.status, 'done');
  assert.match(mirror(), /done/);
  await post(route, { project, status: 'in_progress' }, 400);
});

test('new code task is visible even when blocked at creation and cannot skip the gates', async (t) => {
  const { post, mirror, dir } = await fixture(t);
  fs.mkdirSync(path.join(dir, '.ai'));
  fs.writeFileSync(path.join(dir, '.ai', 'quality.yml'), 'dor:\n  required: [test_plan]\n');
  const project = 'UXA';
  const { task, warning } = await post('tasks', { project, description: 'Implement unit conversion' });
  assert.equal(task.status, 'blocked');
  assert.match(warning, /test_plan/);
  assert.match(warning, /TDD/);
  assert.match(mirror(), /blocked/);
  const route = 'tasks/UXA-1/status';
  await post(route, { project, status: 'in_progress' }, 400);
  await post(route, { project, status: 'done' }, 400);
  assert.match(mirror(), /blocked/);
  const cancelled = await post(route, { project, status: 'cancelled' });
  assert.equal(cancelled.task.status, 'cancelled');
  assert.match(mirror(), /cancelled/);
});

test('a missing checkout blocks task writes and a mirror error reports the committed task', async (t) => {
  const { post, dir } = await fixture(t);
  const body = { project: 'UXA', description: 'Approval', kind: 'non-code' };
  fs.rmdirSync(dir);
  await post('tasks', body, 400);
  assert.equal(fs.existsSync(dir), false);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, '.ai'), 'This is a file, not a directory');
  const { task, warning } = await post('tasks', body);
  assert.equal(task.id, 'UXA-1');
  assert.match(warning, /TASKS\.md/);
  assert.equal(fs.readFileSync(path.join(dir, '.ai'), 'utf8'), 'This is a file, not a directory');
});

test('project and global memory writes respect redaction, deduplication and review status', async (t) => {
  const { post, p } = await fixture(t);
  updateConfig(p, config => ({ ...config, privatePatterns: ['internal-note'] }));
  const body = {
    project: 'UXB', scope: 'project', type: 'rule', title: 'Review',
    text: 'Treat internal-note as confidential', status: 'proposed',
  };
  const { memory } = await post('memory', body);
  assert.equal(memory.project_id, 'project-UXB');
  assert.equal(memory.status, 'proposed');
  assert.equal(memory.title, 'Review');
  assert.equal(memory.type, 'rule');
  assert.equal(memory.body, 'Treat [REDACTED] as confidential');
  const repeated = await post('memory', body);
  assert.equal(repeated.action, 'reinforced');
  assert.equal(repeated.memory.id, memory.id);
  const global = await post('memory', { scope: 'global', text: 'Shared information' });
  assert.equal(global.memory.project_id, null);
  assert.equal(global.memory.status, 'active');
});

test('writes reject malformed input, non-local origins and disabled modules', async (t) => {
  const { p, post } = await fixture(t);
  const task = { project: 'UXA', description: 'A task' };
  const memory = { project: 'UXA', scope: 'project', text: 'A note' };
  await post('tasks', task, 403, { origin: 'https://example.org' });
  await post('tasks', task, 415, { 'content-type': 'text/plain' });
  await post('memory', { ...memory, text: 'x'.repeat(256 * 1024) }, 413);
  for (const project of [undefined, 'all', 'missing', ['UXA']]) {
    await post('tasks', { ...task, project }, 400);
    await post('memory', { ...memory, project }, 400);
  }
  for (const description of ['   ', 'x'.repeat(101), {}]) {
    await post('tasks', { ...task, description }, 400);
  }
  await post('tasks', { ...task, kind: 'invalid' }, 400);
  for (const fields of [{ text: '  ' }, { title: [] }, { type: 'invalid' }, { status: 'archived' }, { scope: 'agent' }]) {
    await post('memory', { ...memory, ...fields }, 400);
  }
  updateConfig(p, config => ({ ...config, modules: { projects: { 'project-UXA': { overrides: { memory: false } } } } }));
  await post('memory', memory, 400);
  await post('tasks', task, 400);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assistantCatalog, assistantPrompt, assistantDelivery, resolveAssistants, assertAssistantOperation } from '../../src/aks/modules/assistants/index.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { createKnowledgeStore } from '../../src/aks/api.mjs';

test('standalone and BB resolve the same custom role and mandatory boundaries', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-assistants-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const p = paths({home});
  fs.mkdirSync(p.configDir);
  const reviewer = { caste: 'workers', profile: 'verifier', boundaries: 'Review accessibility only.' };
  fs.writeFileSync(path.join(p.configDir, 'assistants.json'), JSON.stringify({ 'a11y-review': reviewer }));
  const catalog = assistantCatalog(p);
  assert.deepEqual(new Set(Object.values(catalog).map(role => role.caste)), new Set(['elite','management','workers']));
  assert.match(assistantPrompt(catalog), /Role: orchestrator/);
  assert.match(assistantPrompt(catalog, 'a11y-review'), /Review accessibility only/);
  assert.match(assistantDelivery(catalog)['a11y-review'].mode, /Review accessibility only/);
  assertAssistantOperation(catalog, 'a11y-review', 'task_verify');
  assert.throws(() => assertAssistantOperation(catalog, 'a11y-review', 'task_run'));
  for (const edit of [{caste:'management'},{boundaries:' '},{profile:'constructor'}]) {
    assert.throws(() => resolveAssistants({ 'a11y-review': {...reviewer,...edit} }));
  }
  const store = createKnowledgeStore({home});
  try {
    assert.throws(() => store.taskStart({role:'strategist'}, {description:'Invalid'}), /not allowed/);
    assert.throws(() => store.strategyCreate({role:'strategist'}, {}), /not allowed/);
  } finally { store.close(); }
  assert.equal(assistantPrompt(catalog, 'strategist').match(/^## [1-5]\./gm).length, 5);
});

test('strategist writes only the root STRATEGY.md through strategy_file_write', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-strategist-'));
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-strategist-project-'));
  t.after(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  });
  const store = createKnowledgeStore({ home });
  t.after(() => store.close());
  const project = store.bindProject({ serverId: 'server', externalProjectId: 'strat', name: 'Strat', path: workspace, code: 'STR' });
  const context = { projectId: project.id, agentId: 'astra', role: 'strategist' };
  const catalog = assistantCatalog(paths({ home }));
  assert.equal(catalog.strategist.readOnlyCode, true);
  assert.equal(catalog.strategist.readOnlyMemory, true);
  assert.ok(!catalog.strategist.tools.includes('aks_strategy_file'));
  assert.match(assistantPrompt(catalog, 'strategist'), /aks:strategy-proposal:v1:start/);
  const content = '# STRATEGY.md — Мастер-стратегия проекта\n\n**Текущий этап — 1.**\n';
  const result = store.strategyFileWrite(context, { content });
  assert.deepEqual(result, { path: 'STRATEGY.md', bytes: Buffer.byteLength(content, 'utf8') });
  assert.equal(fs.readFileSync(path.join(workspace, 'STRATEGY.md'), 'utf8'), content);
  assert.deepEqual(fs.readdirSync(workspace), ['STRATEGY.md']);
  assert.throws(() => store.strategyFileWrite(context, { content, path: '/tmp/evil.md' }), /Unsupported parameter: path/);
  assert.throws(() => store.strategyFileWrite(context, { content, projectId: 'p_forged' }), /Unsupported parameter: projectId/);
  assert.throws(() => store.strategyFileWrite(context, { content, taskId: 'AKS-999' }), /Unsupported parameter: taskId/);
  assert.throws(() => store.strategyFileWrite(context, { content: '   ' }), /content is required/i);
  assert.throws(() => store.strategyFileWrite({ role: 'strategist' }, { content }), /registered project context/i);
  assert.throws(() => store.strategyFileWrite({ ...context, projectId: 'p_forged' }, { content }), /registered project context/i);
  for (const role of ['orchestrator', 'planner', 'architect', 'test-writer', 'implementer', 'verifier', 'researcher']) {
    assert.throws(() => store.strategyFileWrite({ ...context, role }, { content }),
      /not allowed to perform operation strategy_file_write/);
  }
  const outside = path.join(home, 'outside.md');
  fs.writeFileSync(outside, 'untouched');
  fs.rmSync(path.join(workspace, 'STRATEGY.md'));
  fs.symlinkSync(outside, path.join(workspace, 'STRATEGY.md'));
  assert.throws(() => store.strategyFileWrite(context, { content }), /symlink/i);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'untouched');
  fs.rmSync(path.join(workspace, 'STRATEGY.md'));
  fs.linkSync(outside, path.join(workspace, 'STRATEGY.md'));
  assert.throws(() => store.strategyFileWrite(context, { content }), /hard link/i);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'untouched');
  fs.rmSync(path.join(workspace, 'STRATEGY.md'));
  fs.mkdirSync(path.join(workspace, 'STRATEGY.md'));
  assert.throws(() => store.strategyFileWrite(context, { content }), /EISDIR|regular file/i);
  assert.equal(fs.statSync(path.join(workspace, 'STRATEGY.md')).isDirectory(), true);
});

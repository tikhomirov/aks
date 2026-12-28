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

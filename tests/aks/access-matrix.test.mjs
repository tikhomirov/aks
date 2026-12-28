import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKnowledgeStore } from '../../src/aks/api.mjs';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { registerAgent, setAgentPermission, canMemory } from '../../src/aks/access.mjs';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-access-'));
  const store = createKnowledgeStore({ home });
  t.after(() => { store.close(); fs.rmSync(home, { recursive: true, force: true }); });
  const a = store.bindProject({ serverId: 'srv', externalProjectId: 'a', name: 'Alpha', domains: ['php'] });
  const b = store.bindProject({ serverId: 'srv', externalProjectId: 'b', name: 'Beta', domains: ['js'] });
  const db = openMemory({ p: paths({ home }) });
  try {
    registerAgent(db, { id: 'impl-a', role: 'implementer' });
    registerAgent(db, { id: 'ver-a', role: 'verifier' });
    registerAgent(db, { id: 'blocked', role: 'implementer' });
    setAgentPermission(db, 'blocked', { namespace: 'project', projectId: a.id, read: false });
  } finally { db.close(); }
  return {
    home, store, a, b,
    contextA: { projectId: a.id, agentId: 'impl-a', taskId: 'task-a' },
    contextB: { projectId: b.id, agentId: 'impl-a', taskId: 'task-b' },
    verifierA: { projectId: a.id, agentId: 'ver-a', taskId: 'task-a' },
    blockedA: { projectId: a.id, agentId: 'blocked', taskId: 'task-a' },
  };
}

test('read global rule does not grant replace or forget; unauthorized writes leave SQLite unchanged', (t) => {
  const { home, store, contextA, verifierA } = fixture(t);
  const global = store.remember({}, { scope: 'global', key: 'rule.global', text: 'Global rule: never silently rewrite rules', type: 'rule' });
  assert.equal(global.memory.status, 'active');
  assert.equal(store.recall(contextA, { query: 'Global rule', scope: 'global' }).items.length, 1);

  const db = openMemory({ p: paths({ home }) });
  const before = db.prepare('SELECT id, body, status, revision FROM memories ORDER BY id').all();
  db.close();

  assert.throws(() => store.remember(contextA, {
    scope: 'global', key: 'rule.global', text: 'Rewritten by agent', type: 'rule', replace: true, expectedRevision: 1,
  }), /access denied/i);
  assert.throws(() => store.forget(contextA, { id: global.memory.id, expectedRevision: 1 }), /access denied/i);
  assert.throws(() => store.remember(verifierA, {
    scope: 'project', key: 'verifier.write', text: 'Verifier must not write memory',
  }), /access denied/i);

  const afterDb = openMemory({ p: paths({ home }) });
  const after = afterDb.prepare('SELECT id, body, status, revision FROM memories ORDER BY id').all();
  afterDb.close();
  assert.deepEqual(after, before, 'denied requests must not mutate SQLite');
});

test('agent proposes global and domain drafts; active changes stay with human or explicit grant', (t) => {
  const { home, store, contextA, a } = fixture(t);
  const coordinator = { ...contextA, role: 'orchestrator', agentId: 'agent-orchestrator' };
  const draft = store.remember(coordinator, { scope: 'global', key: 'proposal.rule', text: 'Proposed global rule', type: 'rule' });
  assert.equal(draft.memory.status, 'proposed', 'agent global remember without active grant becomes a draft proposal');
  assert.throws(() => store.remember(coordinator, {
    scope: 'global', key: 'active.rule', text: 'Active global rule', type: 'rule', status: 'active',
  }), /access denied/i);

  const draftDomain = store.remember(coordinator, { scope: 'domain', domain: 'php', key: 'proposal.domain', text: 'Proposed php rule', type: 'rule' });
  assert.equal(draftDomain.memory.status, 'proposed');
  assert.throws(() => store.remember({ ...contextA, role: 'orchestrator' }, {
    scope: 'domain', domain: 'js', key: 'wrong.domain', text: 'Domain not in project', type: 'rule',
  }), /domain/i, 'domain membership comes from the trusted project context');

  const db = openMemory({ p: paths({ home }) });
  try {
    setAgentPermission(db, 'impl-a', { namespace: 'global', read: true, write: true });
    setAgentPermission(db, 'impl-a', { namespace: `domain/${a.id}`, read: true, write: true });
  } finally { db.close(); }
  assert.equal(canMemory(openMemory({ p: paths({ home }) }), { agentId: 'impl-a', role: 'implementer', scope: 'global', action: 'replace' }), true);
});

test('private memory is still scoped to project and task', (t) => {
  const { store, contextA, contextB } = fixture(t);
  const saved = store.remember(contextA, {
    scope: 'project', key: 'private.note', text: 'Private project alpha note', channel: 'private',
  });
  assert.equal(store.recall(contextA, { query: 'Private project alpha', scope: 'project' }).items.length, 1);
  assert.equal(store.recall(contextB, { query: 'Private project alpha', scope: 'project' }).items.length, 0,
    'same agent in another project must not see private project memory');
  const taskPrivate = store.remember(contextA, {
    scope: 'task', key: 'private.task', text: 'Private task one note', channel: 'private',
  });
  assert.equal(store.recall({ ...contextA, taskId: 'task-2' }, { query: 'Private task one', scope: 'task' }).items.length, 0);
  assert.ok(saved.memory.id);
  assert.ok(taskPrivate.memory.id);
});

test('filtered results are removed before ranking and limit, and output stays within token budget', (t) => {
  const { store, contextA, blockedA } = fixture(t);
  store.remember({}, { scope: 'global', key: 'global.allowed', text: 'needle global allowed result', type: 'fact' });
  for (let i = 0; i < 130; i += 1) {
    store.remember(contextA, { scope: 'project', key: `hidden.${i}`, text: `needle hidden project result ${i}`, type: 'fact' });
  }
  const result = store.recall(blockedA, { query: 'needle', limit: 1 });
  assert.equal(result.items.length, 1, 'allowed global result must not be displaced by denied project rows');
  assert.equal(result.items[0].scope, 'global');
  assert.equal(result.tokens <= 600, true);

  const budget = store.recall(blockedA, { query: 'needle', limit: 10, maxTokens: 25, brief: true });
  assert.ok(budget.tokens <= 25, `recall exceeded maxTokens: ${budget.tokens}`);
});

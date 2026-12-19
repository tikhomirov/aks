import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory } from '../../src/aks/db.mjs';
import { canMemory, registerAgent, revokeAgentPermission, setAgentPermission } from '../../src/aks/access.mjs';
import { createDecision, resolveDecision } from '../../src/aks/governance.mjs';
import { remember } from '../../src/aks/memory.mjs';
import { paths } from '../../src/aks/paths.mjs';

test('access matrix and decision options work on a fresh database', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-gov-unit-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const db = openMemory({ p: paths({ home }) });
  try {
    registerAgent(db, { id: 'impl', role: 'implementer', name: 'Implementer' });
    assert.equal(canMemory(db, { agentId: 'impl', scope: 'project', channel: 'shared', action: 'write' }), true);
    revokeAgentPermission(db, 'impl', { namespace: 'project' });
    assert.equal(canMemory(db, { agentId: 'impl', scope: 'project', channel: 'shared', action: 'write' }), false);
    setAgentPermission(db, 'impl', { namespace: 'project', read: true, write: true });
    assert.equal(canMemory(db, { agentId: 'impl', scope: 'project', channel: 'shared', action: 'write' }), true);
    registerAgent(db, { id: 'review', role: 'verifier', name: 'Verifier' });
    assert.equal(canMemory(db, { agentId: 'review', scope: 'project', channel: 'shared', action: 'read' }), true);
    assert.equal(canMemory(db, { agentId: 'review', scope: 'project', channel: 'shared', action: 'write' }), false);
    assert.equal(canMemory(db, { agentId: 'review', scope: 'task', channel: 'shared', action: 'write' }), false);
    assert.throws(() => remember(db, {
      scope: 'global', key: 'x', text: 'Blocked', agentId: 'impl',
    }), /access denied/i);

    const decision = createDecision(db, {
      scope: 'global', key: 'db', title: 'Database', options: ['SQLite::embedded', 'Postgres'],
    });
    assert.equal(decision.decision.options.length, 2);
    assert.equal(decision.decision.options[0].description, 'embedded');
    const resolved = resolveDecision(db, decision.memory.id, { choice: 2, rationale: 'Production scale' });
    assert.equal(resolved.decision.status, 'resolved');
    assert.equal(resolved.decision.options[1].chosen, 1);
  } finally {
    db.close();
  }
});

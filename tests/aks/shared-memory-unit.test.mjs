import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory } from '../../src/aks/db.mjs';
import { listConflicts, recall, remember, resolveMemory } from '../../src/aks/memory.mjs';
import { paths } from '../../src/aks/paths.mjs';

test('private channel is agent-bound and conflicts are tracked and resolved', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-shared-unit-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const db = openMemory({ p: paths({ home }) });
  try {
    remember(db, { scope: 'global', key: 'note', text: 'Private plan', channel: 'private', agentId: 'agent-a' });
    assert.equal(recall(db, { query: 'Private plan', agentId: 'agent-a' }).items.length, 1);
    assert.equal(recall(db, { query: 'Private plan', agentId: 'agent-b' }).items.length, 0);
    assert.equal(recall(db, { query: 'Private plan' }).items.length, 0);
    assert.throws(() => remember(db, { scope: 'global', key: 'bad', text: 'No owner', channel: 'private' }), /agent/i);

    const first = remember(db, { scope: 'global', key: 'choice', text: 'First', type: 'decision' });
    const second = remember(db, { scope: 'global', key: 'choice', text: 'Second', type: 'decision' });
    assert.equal(second.action, 'conflict');
    assert.equal(listConflicts(db).length, 1);
    assert.equal(listConflicts(db)[0].left_id, first.memory.id);
    assert.equal(listConflicts(db)[0].right_id, second.memory.id);

    resolveMemory(db, second.memory.id, { accept: true, actor: 'human' });
    assert.equal(listConflicts(db).length, 0);
    assert.equal(listConflicts(db, { all: true })[0].status, 'resolved');
    assert.equal(recall(db, { query: 'Second', scope: 'global' }).items.length, 1);
  } finally {
    db.close();
  }
});

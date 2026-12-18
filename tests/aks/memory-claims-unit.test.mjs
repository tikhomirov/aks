import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory } from '../../src/aks/db.mjs';
import { claimMemory, releaseMemory, remember } from '../../src/aks/memory.mjs';
import { paths } from '../../src/aks/paths.mjs';

test('claim renew, conflict and release are atomic and agent-bound', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-claims-unit-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const db = openMemory({ p: paths({ home }) });
  try {
    const memory = remember(db, { scope: 'global', key: 'unit.claim', text: 'Fact' }).memory;
    assert.throws(() => claimMemory(db, memory.id, { agentId: '' }), /agent/i);
    const first = claimMemory(db, memory.id, { agentId: 'a', ttlMinutes: 5 });
    assert.equal(first.action, 'claimed');
    const renewed = claimMemory(db, memory.id, { agentId: 'a', ttlMinutes: 10 });
    assert.equal(renewed.action, 'renewed');
    const foreign = claimMemory(db, memory.id, { agentId: 'b', ttlMinutes: 5 });
    assert.equal(foreign.action, 'conflict');
    assert.equal(foreign.owner, 'a');
    assert.equal(releaseMemory(db, memory.id, { agentId: 'b' }).action, 'conflict');
    assert.equal(releaseMemory(db, memory.id, { agentId: 'a' }).action, 'released');
    assert.equal(claimMemory(db, memory.id, { agentId: 'b', ttlMinutes: 5 }).action, 'claimed');
    assert.equal(releaseMemory(db, memory.id, { agentId: 'a', force: true }).action, 'released');
  } finally {
    db.close();
  }
});

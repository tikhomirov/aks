import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory } from '../../src/aks/db.mjs';
import { maintain } from '../../src/aks/maintain.mjs';
import { remember } from '../../src/aks/memory.mjs';
import { paths } from '../../src/aks/paths.mjs';

test('maintenance keeps channels separate and pin updates existing records', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-maintain-shared-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const db = openMemory({ p: paths({ home }) });
  try {
    const shared = remember(db, { scope: 'global', key: 'same.key', text: 'Shared fact', channel: 'shared' });
    const handoff = remember(db, { scope: 'global', key: 'same.key', text: 'Shared fact', channel: 'handoff' });
    assert.equal(handoff.action, 'created');
    assert.notEqual(shared.memory.id, handoff.memory.id);
    const preview = maintain(db, db, { dryRun: true });
    assert.equal(preview.deduped, 0, 'different channels are not duplicates');
    assert.equal(db.prepare("SELECT status FROM memories WHERE id = ?").get(handoff.memory.id).status, 'active');

    const existing = remember(db, { scope: 'global', key: 'pin.existing', text: 'Pin me' });
    assert.equal(existing.memory.pinned, 0);
    const pinned = remember(db, { scope: 'global', key: 'pin.existing', text: 'Pin me', pinned: true });
    assert.equal(pinned.action, 'reinforced');
    assert.equal(pinned.memory.pinned, 1);
  } finally {
    db.close();
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { memoryGetFixture, observedDatabase } from './memory-get-fixture.mjs';

// Harness calibration only: actual SQLite queries, no fake reader/SQL interpreter.
test('trace records executed details and actual endpoint rows without altering SQLite results', t => {
  const f = memoryGetFixture(t);
  const db = openMemory({ p: paths({ home: f.home }), readOnly: true });
  try {
    const trace = observedDatabase(db);
    const prepared = trace.db.prepare('SELECT revision FROM memory_versions WHERE memory_id = ?');
    assert.equal(trace.detailReads.length, 0, 'preparation is not execution');
    assert.deepEqual(prepared.all(f.parent.id), db.prepare('SELECT revision FROM memory_versions WHERE memory_id = ?').all(f.parent.id));
    assert.equal(trace.detailReads.length, 1);
    const sql = 'SELECT m.id, m.title FROM memory_links l JOIN memories m ON m.id=l.to_id WHERE l.from_id=?';
    const actual = trace.db.prepare(sql).all(f.parent.id);
    assert.deepEqual(actual, db.prepare(sql).all(f.parent.id));
    assert.deepEqual(trace.linkRows, actual);
    assert.ok(trace.linkRows.some(row => row.id === f.foreign.id), 'calibration detects real denied endpoint materialization');
    assert.equal(trace.detailReads.length, 2);
  } finally { db.close(); }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fixture, traceDatabase } from './bound-recall.mjs';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { embedText } from '../../src/aks/modules/models/semantic.mjs';
test('real SQLite candidate trace and query-only semantic fixture calibration', t => {
  const f = fixture(t);
  const db = openMemory({ p: paths({ home: f.home }), readOnly: true });
  try {
    const trace = traceDatabase(db);
    const sql = 'SELECT m.* FROM memories m WHERE m.id=?';
    const actual = trace.db.prepare(sql).all(f.allowed.id);
    assert.deepEqual(actual, db.prepare(sql).all(f.allowed.id));
    assert.equal(trace.batches[0].rows[0].id, f.allowed.id);
    assert.deepEqual(embedText('synthetic query', f.semanticConfig.semantic), [1, 0]);
    assert.equal(fs.readFileSync(f.stdinFile, 'utf8'), 'synthetic query');
  } finally { db.close(); }
});

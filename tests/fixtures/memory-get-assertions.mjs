import assert from 'node:assert/strict';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { observedDatabase } from './memory-get-fixture.mjs';

// Frozen assertions: GREEN must run these unchanged against the named scoped reader.
export function assertMetadata(reader, f) {
  const db = openMemory({ p: paths({ home: f.home }), readOnly: true });
  try {
    const observed = observedDatabase(db);
    const result = reader(observed.db, { projectId: f.a.id }, f.parent.id);
    assert.equal(result.body, 'parent revised fixture body');
    assert.equal(result.versions.length, 1);
    assert.equal(result.versions[0].revision, 1);
    assert.deepEqual(result.links.map(link => link.id).sort((a, b) => a - b),
      [f.outgoing.id, f.incoming.id].sort((a, b) => a - b));
    // Real SQLite result rows are observed before reader post-filtering.
    // These frozen assertions require the existing endpoint shape (id/title).
    for (const row of observed.linkRows) {
      assert.ok([f.outgoing.id, f.incoming.id].includes(row.id), 'SQL must not materialize denied endpoint metadata');
    }
  } finally { db.close(); }
}

export function assertNoDeniedDetails(reader, f, id) {
  const db = openMemory({ p: paths({ home: f.home }), readOnly: true });
  try {
    const observed = observedDatabase(db);
    const result = reader(observed.db, { projectId: f.a.id }, id);
    assert.equal(observed.detailReads.length, 0, 'denied/absent parent must execute zero version/link-detail reads');
    assert.equal(result, null);
  } finally { db.close(); }
}

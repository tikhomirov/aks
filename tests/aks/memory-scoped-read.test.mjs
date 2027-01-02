import test from 'node:test';
import assert from 'node:assert/strict';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { readProjectSharedMemory } from '../../src/aks/modules/memory/scoped-read.mjs';
import { memoryGetFixture } from '../fixtures/memory-get-fixture.mjs';
import { assertMetadata, assertNoDeniedDetails } from '../fixtures/memory-get-assertions.mjs';

for (const kind of ['archived', 'expired']) {
  test(`scoped direct reader retains admitted ${kind} detail while denying foreign ${kind} parent`, t => {
    const f = memoryGetFixture(t);
    const { admitted, denied } = f.lifecycle.find(row => row.kind === kind);
    const db = openMemory({ p: paths({ home: f.home }), readOnly: true });
    try {
      const result = readProjectSharedMemory(db, { projectId: f.a.id }, admitted.id);
      assert.equal(result.body, `${kind}-admitted fixture body`);
      assert.equal(result.project_id, f.a.id);
      assert.equal(result.scope, 'project');
      assert.equal(result.channel, 'shared');
      if (kind === 'archived') assert.equal(result.status, 'archived');
      else assert.equal(result.expires_at, 946684800000);
    } finally { db.close(); }
    assertNoDeniedDetails(readProjectSharedMemory, f, denied.id);
  });
}

// Frozen named interface. Missing-module failure is NOT behavioral RED evidence.
test('scoped reader retains admitted versions and only admitted endpoints in both directions', t => {
  assertMetadata(readProjectSharedMemory, memoryGetFixture(t));
});
test('scoped reader denied parent executes zero detail reads', t => {
  const f = memoryGetFixture(t);
  assertNoDeniedDetails(readProjectSharedMemory, f, f.foreign.id);
});
test('scoped reader absent parent executes zero detail reads', t => {
  assertNoDeniedDetails(readProjectSharedMemory, memoryGetFixture(t), 99999999);
});

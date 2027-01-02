import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { recallProjectSharedMemory } from '../../src/aks/modules/memory/scoped-recall.mjs';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { approxTokens } from '../../src/aks/util.mjs';
import { fixture, budgetFixture, traceDatabase, collectForbidden } from './bound-recall.mjs';

// Missing adapter is interface absence, not behavioral RED; excluded from default glob.
test('scoped budget skip and default limit operate on seven admitted IDs', t => {
  const f = budgetFixture(t);
  const db = openMemory({ p: paths({ home: f.home }), readOnly: true });
  try {
    const defaults = recallProjectSharedMemory(db, { projectId: f.a.id }, { query: 'defaultneedle', brief: true, maxTokens: 0 });
    assert.deepEqual(defaults.items.map(row => row.id), f.cards.slice(1, 6).map(row => row.id));
    assert.equal(defaults.total, 6);
    const expected = `m_${f.cards[1].id} project/fact 2030-01-01 conf 0.80 key=budget-1 — budgetneedle fitting1`;
    const result = recallProjectSharedMemory(db, { projectId: f.a.id }, { query: 'budgetneedle', brief: true, limit: 1, maxTokens: approxTokens(expected) + 1 });
    assert.deepEqual(result.items.map(row => row.id), [f.cards[1].id]);
    assert.equal(result.tokens, approxTokens(expected) + 1);
    assert.equal(result.text, `${expected}\n\n(показано 1 из 7; остальные обрезаны бюджетом токенов — увеличь --max-tokens или используй --brief)`);
  } finally { db.close(); }
});
test('scoped recall default limit and budget preserve admitted totals', t => {
  const f = fixture(t);
  const db = openMemory({ p: paths({ home: f.home }), readOnly: true });
  try {
    const result = recallProjectSharedMemory(db, { projectId: f.a.id });
    assert.deepEqual(result.items.map(row => row.id).sort((a,b) => a-b), [f.parent.id, f.outgoing.id, f.incoming.id, f.allowed.id].sort((a,b) => a-b));
    assert.ok(result.items.some(row => row.id === f.allowed.id));
    assert.ok(result.tokens <= 600);
    assert.equal(result.total, 4);
    assert.doesNotMatch(result.text, /обрезаны бюджетом/);
  } finally { db.close(); }
});
test('scoped recall excludes archived and expired admitted rows', t => {
  const f = fixture(t);
  const db = openMemory({ p: paths({ home: f.home }), readOnly: true });
  try {
    for (const { kind, admitted } of f.lifecycle) {
      const result = recallProjectSharedMemory(db, { projectId: f.a.id }, { query: `${kind}-admitted` });
      assert.deepEqual(result.items.map(row => row.id), []);
      assert.equal(result.text, 'Nothing found.');
      assert.ok(!result.text.includes(`m_${admitted.id} `));
    }
  } finally { db.close(); }
});
for (const branch of ['fts', 'empty', 'semantic']) test(`scoped recall ${branch} admits actual SQLite candidates before ranking`, t => {
  const f = fixture(t);
  const db = openMemory({ p: paths({ home: f.home }), readOnly: true });
  try {
    const trace = traceDatabase(db);
    const result = recallProjectSharedMemory(trace.db, { projectId: f.a.id }, {
      query: branch === 'empty' ? '' : 'quartz', limit: 50, maxTokens: 0,
      ...(branch === 'semantic' ? { semanticConfig: f.semanticConfig } : {}),
    });
    assert.ok(trace.batches.some(batch => branch === 'fts' ? batch.sql.includes('memory_fts MATCH') : branch === 'empty' ? !batch.sql.includes('memory_fts') : !batch.sql.includes('memory_fts')));
    const forbidden = [];
    for (const batch of trace.batches) for (const row of batch.rows) {
      const denied = f.rows.find(item => item.id === row.id && item.label !== 'allowed');
      forbidden.push(...[
        [row.project_id === f.a.id, `${branch} candidate ${row.id} project_id mismatch`],
        [row.scope === 'project', `${branch} candidate ${row.id} scope mismatch`],
        [row.channel === 'shared', `${branch} candidate ${row.id} channel mismatch`],
        [!denied, `${branch} candidate admits denied ${denied?.label ?? row.id}`],
      ].filter(([ok]) => !ok).map(([, reason]) => reason));
      if (denied) {
        for (const [marker, field] of [
          [`quartz ${denied.label}`, 'title/body'], [`quartz ${denied.label} body`, 'body'], [`marker-${denied.label}`, 'source'],
        ]) {
          const leaked = [row.title, row.body, row.source, row.source_ref].some(value => typeof value === 'string' && value.includes(marker));
          if (leaked) forbidden.push(`${branch} candidate ${row.id} leaks denied ${denied.label} ${field}`);
        }
      }
    }
    assert.deepEqual(forbidden, [], `unscoped ${branch} candidate boundary: ${forbidden.join('; ')}`);
    assert.ok(result.items.some(row => row.id === f.allowed.id));
    assert.deepEqual(collectForbidden(result.text, f.rows.slice(1)), [], `forbidden ${branch} output markers`);
    const totalNote = result.text.match(/\n\n\(показано (\d+) из (\d+)/);
    assert.ok(totalNote, `${branch} total metadata present`);
    const expectedCount = branch === 'empty' ? 4 : 1;
    assert.equal(Number(totalNote[1]), expectedCount, `${branch} shown count equals admitted A`);
    assert.equal(Number(totalNote[2]), expectedCount, `${branch} total equals admitted A only`);
    if (branch === 'semantic') assert.equal(fs.readFileSync(f.stdinFile, 'utf8'), 'quartz');
  } finally { db.close(); }
});
test('scoped recall exact single brief card token boundary and unlimited nonpositive budgets', t => {
  const f = fixture(t);
  const db = openMemory({ p: paths({ home: f.home }), readOnly: true });
  try {
    // Fixed fixture date/confidence/source: expected public card is not derived from engine output.
    const card = `m_${f.allowed.id} project/fact 2030-01-01 conf 0.50 key=quartz-allowed — quartz allowed`;
    const cost = approxTokens(card) + 1;
    for (const maxTokens of [cost, 0, -1]) {
      const result = recallProjectSharedMemory(db, { projectId: f.a.id }, { query: 'allowed', brief: true, maxTokens });
      assert.equal(result.text, `${card}\n\n(показано 1 из 1)`); assert.deepEqual(result.items.map(row => row.id), [f.allowed.id]);
    }
    const tiny = recallProjectSharedMemory(db, { projectId: f.a.id }, { query: 'allowed', brief: true, maxTokens: cost - 1 });
    assert.equal(tiny.text, 'Nothing found.\n\n(показано 0 из 1; остальные обрезаны бюджетом токенов — увеличь --max-tokens или используй --brief)');
  } finally { db.close(); }
});

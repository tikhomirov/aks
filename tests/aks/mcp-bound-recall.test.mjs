import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, budgetFixture, call, deniedLabels, collectForbidden } from '../fixtures/bound-recall.mjs';
import { approxTokens } from '../../src/aks/util.mjs';


test('seven admitted matches honor default five limit with known IDs', t => {
  const f = budgetFixture(t);
  const text = call(f, { query: 'defaultneedle', brief: true, maxTokens: 0 }).content[0].text;
  for (const row of f.cards.slice(1, 6)) assert.ok(text.includes(`m_${row.id} `));
  for (const row of [f.cards[0], f.cards[6]]) assert.ok(!text.includes(`m_${row.id} `));
  assert.match(text, /показано 5 из 6/);
});
test('oversized first card is skipped and known fitting card consumes exact budget', t => {
  const f = budgetFixture(t);
  const expected = `m_${f.cards[1].id} project/fact 2030-01-01 conf 0.80 key=budget-1 — budgetneedle fitting1`;
  const text = call(f, { query: 'budgetneedle', brief: true, limit: 1, maxTokens: approxTokens(expected) + 1 }).content[0].text;
  assert.equal(text, `${expected}\n\n(показано 1 из 7; остальные обрезаны бюджетом токенов — увеличь --max-tokens или используй --brief)`);
});
test('invalid query is rejected before absent Memory can be opened or created', t => {
  const f = fixture(t);
  const store = path.join(f.home, 'data', 'aks.db');
  fs.rmSync(store);
  const result = call(f, { query: null });
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, 'Error: Invalid query');
  assert.equal(fs.existsSync(store), false);
});

// A1: each forbidden marker is checked independently (all failures collected, never early-exit).
for (const query of ['quartz', '']) {
  const branch = query ? 'FTS' : 'empty';
  test(`bound ${branch} recall admits only A project/shared rows with expected total`, t => {
    const f = fixture(t);
    const result = call(f, { query, limit: 50, maxTokens: 0 });
    assert.equal(result.isError, undefined);
    const text = result.content[0].text;
    assert.equal(result.content.length, 1);
    const missing = [
      [`m_${f.allowed.id} `, 'admitted A ID'],
      ['key=quartz-allowed', 'admitted A key'],
      ['quartz allowed —', 'admitted A title'],
      ['quartz allowed body', 'admitted A body'],
      ['source: marker-allowed', 'admitted A source'],
    ].filter(([marker]) => !text.includes(marker)).map(([, name]) => name);
    assert.deepEqual(missing, [], `missing admitted ${branch} markers: ${missing.join(', ')}`);
    const totalNote = text.match(/показано (\d+) из (\d+)/);
    const expectedCount = branch === 'FTS' ? 1 : 4;
    assert.ok(totalNote, `admitted ${branch} total footer present`);
    assert.equal(Number(totalNote[1]), expectedCount, `shown count equals admitted A ${branch} rows`);
    assert.equal(Number(totalNote[2]), expectedCount, `total equals admitted A ${branch} rows only`);
    assert.doesNotMatch(text, /обрезаны бюджетом/, 'no truncation note with maxTokens=0');
  });
  for (const label of deniedLabels) {
    test(`bound ${branch} recall independently excludes denied ${label} fields`, t => {
      const f = fixture(t);
      const row = f.rows.find(item => item.label === label);
      assert.ok(row, `seeded denied ${label}`);
      const result = call(f, { query, limit: 50, maxTokens: 0 });
      assert.equal(result.isError, undefined);
      const text = result.content[0].text;
      const failures = collectForbidden(text, [row]);
      assert.deepEqual(failures, [], `forbidden ${branch} ${label} markers present: ${failures.join(', ')}`);
    });
  }
  test(`bound ${branch} recall total and truncation metadata exclude every denied field`, t => {
    const f = fixture(t);
    const result = call(f, { query, limit: 50, maxTokens: 0 });
    assert.equal(result.isError, undefined);
    const text = result.content[0].text;
    const totalNote = text.match(/\n\n\(показано \d+ из \d+(; остальные обрезаны бюджетом токенов — увеличь --max-tokens или используй --brief)?\)$/);
    const footer = totalNote ? totalNote[0] : '(no total/truncation footer)';
    const failures = collectForbidden(footer, f.rows.slice(1));
    assert.deepEqual(failures, [], `forbidden ${branch} markers in total/truncation metadata: ${failures.join(', ')}`);
    assert.ok(totalNote, `admitted ${branch} total footer present`);
    const expectedCount = branch === 'FTS' ? 1 : 4;
    assert.equal(Number(footer.match(/показано (\d+) из/)[1]), expectedCount, 'footer shown count counts only admitted A');
    assert.equal(Number(footer.match(/из (\d+)/)[1]), expectedCount, 'footer total counts only admitted A');
    assert.equal(footer.includes('обрезаны бюджетом'), false, 'no truncation note with unlimited budget');
  });
}
test('positive existing recall returns admitted full body and brief title', t => {
  const f = fixture(t);
  assert.match(call(f, { query: 'allowed' }).content[0].text, /quartz allowed body/);
  const brief = call(f, { query: 'allowed', brief: true }).content[0].text;
  assert.match(brief, /quartz allowed/); assert.doesNotMatch(brief, /quartz allowed body/);
});
test('denied high-confidence candidate cannot consume limit one or distort total', t => {
  const f = fixture(t);
  const text = call(f, { query: 'quartz', limit: 1 }).content[0].text;
  assert.match(text, new RegExp(`m_${f.allowed.id} `));
  assert.match(text, /показано 1 из 1/);
  assert.doesNotMatch(text, /из [2-9]/);
  const failures = collectForbidden(text, f.rows.slice(1));
  assert.deepEqual(failures, [], `forbidden limit-one markers present: ${failures.join(', ')}`);
});
test('truncation metadata under a tiny budget never exposes denied fields', t => {
  const f = fixture(t);
  const capped = call(f, { query: 'quartz', limit: 50, maxTokens: 1 });
  const text = capped.content[0].text;
  assert.equal(text, 'Nothing found.\n\n(показано 0 из 1; остальные обрезаны бюджетом токенов — увеличь --max-tokens или используй --brief)');
  const footer = text.slice(text.indexOf('\n\n('));
  const failures = collectForbidden(footer, f.rows.slice(1));
  assert.deepEqual(failures, [], `forbidden markers in truncation metadata: ${failures.join(', ')}`);
});
for (const binding of [null, ' ', 'p_unknown', 'Alpha', '/synthetic/path']) test(`recall binding fails closed: ${binding}`, t => {
  const f = fixture(t);
  const result = call(f, { query: 'quartz' }, binding);
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, 'Error: Registered project ID binding is required');
});
for (const key of ['project', 'scope', 'taskId', 'agentId', 'role', 'allProjects', 'domain', 'includeProposed']) test(`recall rejects independent override ${key}`, t => {
  const f = fixture(t);
  if (key === 'project') fs.writeFileSync(path.join(f.home, 'config', 'config.json'), JSON.stringify({ modules: { projects: { p_unknown: 'invalid' } } }));
  const result = call(f, { query: 'quartz', [key]: key === 'project' ? 'p_unknown' : 'fixture' });
  assert.equal(result.isError, true); assert.equal(result.content[0].text, `Error: Unsupported parameter: ${key}`);
});
for (const [key, value] of [['query', null], ['brief', 'true'], ['limit', 0], ['limit', 51], ['limit', 1.5], ['limit', '1'], ['maxTokens', '10'], ['maxTokens', null]]) test(`recall validates ${key}=${JSON.stringify(value)} before Memory open`, t => {
  const f = fixture(t);
  const store = path.join(f.home, 'data', 'aks.db');
  // Existing real store bytes must remain unchanged; error precedence is observable.
  fs.writeFileSync(store, 'synthetic invalid SQLite sentinel');
  const before = fs.readFileSync(store);
  const result = call(f, { [key]: value });
  assert.equal(result.isError, true); assert.equal(result.content[0].text, `Error: Invalid ${key}`);
  assert.deepEqual(fs.readFileSync(store), before);
});

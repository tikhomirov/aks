import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { historySearch } from '../../src/aks/modules/history/index.mjs';

const schema = fs.readFileSync(new URL('../../src/aks/history-schema.sql', import.meta.url), 'utf8');

function openTempHistory() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-history-tool-noise-'));
  const file = path.join(root, 'history.db');
  const db = new DatabaseSync(file);
  db.exec(schema);
  return {
    root,
    db,
    close: () => {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function seedTurns(db, turns) {
  db.prepare("INSERT INTO sessions(id, agent, created_at) VALUES('fixture', 'agent', 1000)").run();
  const insert = db.prepare("INSERT INTO turns(session_id, agent, role, text, ts, hash) VALUES('fixture', 'agent', ?, ?, ?, ?)");
  turns.forEach((turn, index) => {
    insert.run(turn.role, turn.text, turn.ts ?? 1000 + index, `fixture-hash-${index}`);
  });
}

// Tool output repeats the query term many times, so bm25 ranks it above the
// human turn. This is the tool-noise fixture for AKS-59.
function toolNoise(term) {
  return Array.from({ length: 7 }, (_, index) => ({
    role: 'tool',
    text: `tool run_${term}: ${term} ${term} ${term} ${term} ${term} ${term} result: output ${index}`,
    ts: 2000 + index,
  }));
}

function isHit(db, query, phrase, { includeTool = false } = {}) {
  const result = historySearch(db, { query, limit: 5, maxTokens: 10000, includeTool });
  return result.items.some((item) => item.role !== 'tool' && item.text.includes(phrase));
}

test('history search excludes role=tool from top results by default and keeps the data', () => {
  const s = openTempHistory();
  try {
    seedTurns(s.db, [
      { role: 'user', text: 'We decided to use PostgreSQL for storage.', ts: 1000 },
      { role: 'assistant', text: 'Accepted, PostgreSQL.', ts: 1001 },
      ...toolNoise('PostgreSQL'),
    ]);
    const result = historySearch(s.db, { query: 'PostgreSQL', limit: 50, maxTokens: 10000 });
    assert.ok(result.items.length > 0, 'AKS-59 RED: search must return human turns');
    for (const item of result.items) {
      assert.notEqual(item.role, 'tool', `AKS-59 RED: role=tool leaked into default output: ${item.text}`);
    }
    const texts = result.items.map((item) => item.text).join('\n');
    assert.match(texts, /PostgreSQL for storage/, 'AKS-59 RED: human decision must stay reachable');
    const toolRows = s.db.prepare("SELECT COUNT(*) AS count FROM turns WHERE role = 'tool'").get().count;
    assert.equal(toolRows, 7, 'AKS-59 RED: tool data must not be deleted, only hidden from output');
  } finally {
    s.close();
  }
});

test('explicit includeTool option brings role=tool back into the output', () => {
  const s = openTempHistory();
  try {
    seedTurns(s.db, [
      { role: 'user', text: 'We decided to use PostgreSQL for storage.', ts: 1000 },
      ...toolNoise('PostgreSQL'),
    ]);
    const result = historySearch(s.db, { query: 'PostgreSQL', limit: 50, maxTokens: 10000, includeTool: true });
    assert.ok(result.items.some((item) => item.role === 'tool'), 'AKS-59 RED: includeTool must surface role=tool turns');
    assert.ok(result.items.some((item) => item.role === 'user'), 'AKS-59 RED: includeTool must keep human turns');

    const explicitRole = historySearch(s.db, { role: 'tool', limit: 50, maxTokens: 10000 });
    assert.ok(explicitRole.items.length >= 7, 'AKS-59 RED: explicit role=tool filter must return tool turns');
    for (const item of explicitRole.items) assert.equal(item.role, 'tool');
  } finally {
    s.close();
  }
});

test('hit@5 on control questions is not worse than the previous include-everything behavior', () => {
  const s = openTempHistory();
  try {
    const controls = [
      { query: 'PostgreSQL', phrase: 'chosen storage engine' },
      { query: 'rsync', phrase: 'chosen deploy tool' },
      { query: 'Terraform', phrase: 'chosen infra tool' },
      { query: 'pytest', phrase: 'chosen test runner' },
      { query: 'Redis', phrase: 'chosen cache' },
    ];
    const turns = [];
    let ts = 1000;
    for (const control of controls) {
      turns.push({ role: 'user', text: `We decided: ${control.query} is the ${control.phrase}.`, ts: ts += 1 });
      turns.push({ role: 'assistant', text: `Noted, ${control.phrase}: ${control.query}.`, ts: ts += 1 });
      turns.push(...toolNoise(control.query));
    }
    seedTurns(s.db, turns);

    const defaultHits = controls.filter((control) => isHit(s.db, control.query, control.phrase)).length;
    const baselineHits = controls.filter((control) => isHit(s.db, control.query, control.phrase, { includeTool: true })).length;
    assert.equal(defaultHits, controls.length, `AKS-59 RED: expected hit@5 on every control question, got ${defaultHits}/${controls.length}`);
    assert.ok(defaultHits >= baselineHits, `AKS-59 RED: default hit@5 (${defaultHits}) must not be worse than previous behavior (${baselineHits})`);
  } finally {
    s.close();
  }
});

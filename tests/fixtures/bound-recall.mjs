import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { memoryGetFixture } from './memory-get-fixture.mjs';
import { createKnowledgeStore } from '../../src/aks/api.mjs';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
export function fixture(t) {
  const f = memoryGetFixture(t);
  const store = createKnowledgeStore({ home: f.home });
  const rows = [];
  try {
    for (const [label, context, input] of [
      ['allowed', { projectId: f.a.id }, {}], ['foreign', { projectId: f.b.id }, {}],
      ['global', {}, { scope: 'global' }], ['domain', { projectId: f.a.id }, {}],
      ['task', { projectId: f.a.id }, {}], ['agent', { projectId: f.a.id }, {}],
      ['private', { projectId: f.a.id }, {}], ['handoff', { projectId: f.a.id }, { channel: 'handoff' }],
    ]) rows.push({ label, ...store.remember(context, { text: `quartz ${label} body`, title: `quartz ${label}`, key: `quartz-${label}`, ...input }).memory });
  } finally { store.close(); }
  const db = openMemory({ p: paths({ home: f.home }) });
  try {
    db.prepare('UPDATE projects SET domains=? WHERE id=?').run('["fixture"]', f.a.id);
    for (const row of rows) {
      db.prepare('UPDATE memories SET updated_at=?, confidence=?, source=? WHERE id=?').run(1893456000000, row.label === 'foreign' ? 1 : 0.5, `marker-${row.label}`, row.id);
      if (['domain', 'task', 'agent'].includes(row.label)) db.prepare('UPDATE memories SET scope=?, domain=? WHERE id=?').run(row.label, 'fixture', row.id);
      if (row.label === 'private') db.prepare("UPDATE memories SET channel='private',agent_id='other' WHERE id=?").run(row.id);
      db.prepare('INSERT INTO memory_embeddings(memory_id,model,dim,vector,updated_at) VALUES(?,?,?,?,?)').run(row.id, 'fixture', 2, '[1,0]', 1);
    }
  } finally { db.close(); }
  const command = path.join(f.root, 'embed.mjs');
  const stdinFile = path.join(f.root, 'query.txt');
  fs.writeFileSync(command, `import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(stdinFile)},fs.readFileSync(0,'utf8'));console.log('[1,0]');`);
  const semanticConfig = { semantic: { enabled: true, cmd: `${JSON.stringify(process.execPath)} ${JSON.stringify(command)}`, model: 'fixture', dimensions: 2 } };
  return { ...f, rows, allowed: rows[0], semanticConfig, stdinFile };
}
export function call(f, args, binding = f.a.id) {
  const env = { ...f.env };
  if (binding === null) delete env.AKS_PROJECT_ID; else env.AKS_PROJECT_ID = binding;
  const child = spawnSync(process.execPath, [bin, 'mcp'], { cwd: f.cwd, env, encoding: 'utf8', timeout: 5000,
    input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_recall', arguments: args } }) + '\n' });
  assert.ifError(child.error); assert.equal(child.status, 0, child.stderr);
  const response = child.stdout.trim().split('\n').map(line => JSON.parse(line)).find(item => item.id === 1);
  assert.ok(response?.result, child.stdout); return response.result;
}
export function budgetFixture(t) {
  const f = fixture(t);
  const store = createKnowledgeStore({ home: f.home });
  const cards = [];
  try {
    for (let i = 0; i < 7; i++) cards.push(store.remember({ projectId: f.a.id }, {
      key: `budget-${i}`, title: i === 0 ? `budgetneedle ${'oversized '.repeat(100)}` : `budgetneedle fitting${i}`,
      text: i === 0 ? 'budgetneedle body0' : `budgetneedle defaultneedle body${i}`,
    }).memory);
  } finally { store.close(); }
  const db = openMemory({ p: paths({ home: f.home }) });
  try {
    for (let i = 0; i < cards.length; i++) db.prepare('UPDATE memories SET updated_at=?,confidence=?,evidence_count=1 WHERE id=?').run(1893456000000, 0.9 - i * 0.1, cards[i].id);
  } finally { db.close(); }
  return { ...f, cards };
}

// A1: every forbidden output marker is collected independently; no early exit on first failure.
export const deniedLabels = ['foreign', 'global', 'domain', 'task', 'agent', 'private', 'handoff'];
export function forbiddenMarkers(row) {
  return [
    [`m_${row.id} `, `${row.label} ID`],
    [`key=quartz-${row.label}`, `${row.label} key`],
    [`quartz ${row.label} —`, `${row.label} title`],
    [`quartz ${row.label} body`, `${row.label} body`],
    [`source: marker-${row.label}`, `${row.label} source`],
    [`quartz ${row.label}`, `${row.label} title/body text`],
  ];
}
export function collectForbidden(text, rows) {
  return rows.flatMap(row => forbiddenMarkers(row)
    .filter(([marker]) => text.includes(marker))
    .map(([, name]) => name));
}

export function traceDatabase(db) {
  const batches = [];
  return { batches, db: { prepare(sql) {
    const stmt = db.prepare(sql);
    return new Proxy(stmt, { get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      return (...args) => {
        const result = value.apply(target, args);
        if (key === 'all' && /FROM (?:memory_fts|memories m)/.test(sql)) batches.push({ sql, rows: result.map(row => ({ ...row })) });
        return result;
      };
    } });
  } } };
}

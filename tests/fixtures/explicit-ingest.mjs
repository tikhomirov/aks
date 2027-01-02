import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createKnowledgeStore } from '../../src/aks/api.mjs';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { moduleStatus } from '../../src/aks/modules.mjs';
export const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
export const marker = 'INGEST_PRIVATE_MARKER_20270102';
export const body = `quartzneedle owner fixture ${marker}`;
export const savedBody = 'quartzneedle owner fixture [REDACTED]';
export function isolatedEnv(root) {
  return { HOME: path.join(root, 'home'), AKS_HOME: path.join(root, 'profile'), TMPDIR: path.join(root, 'tmp'), XDG_CONFIG_HOME: path.join(root, 'xdg-config'), XDG_DATA_HOME: path.join(root, 'xdg-data'), XDG_STATE_HOME: path.join(root, 'xdg-state'), XDG_CACHE_HOME: path.join(root, 'xdg-cache'), PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', TZ: 'UTC' };
}
export function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explicit-ingest-'));
  const env = isolatedEnv(root);
  for (const [key, value] of Object.entries(env)) if (key.endsWith('HOME') || key === 'TMPDIR') fs.mkdirSync(value, { recursive: true });
  const cwd = path.join(root, 'cwd'); fs.mkdirSync(cwd);
  const p = paths({ home: env.AKS_HOME });
  fs.mkdirSync(p.configDir, { recursive: true });
  fs.writeFileSync(p.configFile, JSON.stringify({ modules: { profile: 'Minimal' }, privatePatterns: [marker], semantic: { enabled: false }, summaries: { enabled: false }, reflect: { provider: 'none' } }));
  const store = createKnowledgeStore({ home: env.AKS_HOME });
  let a, b;
  try {
    a = store.bindProject({ serverId: 'fixture', externalProjectId: 'a', name: 'Alpha', path: cwd });
    b = store.bindProject({ serverId: 'fixture', externalProjectId: 'b', name: 'Beta' });
  } finally { store.close(); }
  const f = { root, env, cwd, p, a, b, records: [], snapshots: [], traced: false };
  t.after(() => {
    const evidence = path.join(os.tmpdir(), 'evidence', path.basename(root));
    fs.mkdirSync(evidence, { recursive: true });
    fs.writeFileSync(path.join(evidence, 'records.json'), JSON.stringify({ a, b, env, records: f.records, snapshots: f.snapshots, optionalBaseline: f.optional, config: JSON.parse(fs.readFileSync(p.configFile)), trigger }, null, 2));
    for (const name of fs.readdirSync(root)) if (name.includes('.trace')) fs.copyFileSync(path.join(root, name), path.join(evidence, name));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const db = openMemory({ p });
  try {
    // Explicit patterns avoid consulting any implicit setup-process profile.
    const { remember } = memoryCore;
    f.sentinel = remember(db, { project: b.id, text: 'betasentinel foreign fixture', title: 'betasentinel foreign fixture', key: 'beta-sentinel', source: 'fixture', privatePatterns: [marker] }).memory;
  } finally { db.close(); }
  f.optional = optionalState(f);
  checkModules(f);
  return f;
}
import * as memoryCore from '../../src/aks/modules/memory/index.mjs';
export function checkModules(f) {
  for (const id of [undefined, f.a.id, f.b.id]) for (const [name, state] of Object.entries(moduleStatus(f.p, id).modules)) {
    assert.equal(state.active, name === 'memory', `${name} active`);
    assert.equal(state.enabled, name === 'memory', `${name} enabled`);
  }
}
export function connect(f, readOnly = false) { return openMemory({ p: f.p, readOnly }); }
export function snapshotDb(db) {
  const result = {};
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'memory_fts%' ORDER BY name").all();
  for (const { name } of tables) {
    assert.match(name, /^[a-z_]+$/);
    const columns = db.prepare(`PRAGMA table_info("${name}")`).all();
    const keys = columns.filter(c => c.pk).sort((a,b) => a.pk-b.pk).map(c => c.name);
    const order = (keys.length ? keys : columns.map(c => c.name)).map(k => `"${k}"`).join(',');
    result[name] = db.prepare(`SELECT * FROM "${name}" ORDER BY ${order}`).all().map(row => ({ ...row }));
  }
  return result;
}
export function snapshot(f) { const db = connect(f, true); try { const rows = snapshotDb(db); f.snapshots.push(rows); return rows; } finally { db.close(); } }
function files(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name)).flatMap(e => {
    const target = path.join(dir, e.name);
    return e.isDirectory() ? files(target, base) : [[path.relative(base, target), fs.readFileSync(target).toString('base64')]];
  });
}
export function optionalState(f) {
  for (const db of [f.p.historyDb, f.p.captureDb]) for (const suffix of ['', '-wal', '-shm', '-journal']) assert.equal(fs.existsSync(db + suffix), false, db + suffix);
  return Object.fromEntries(['policyDir','agentsDir','skillsDir','jobsDir','sourcesDir'].map(k => [k, files(f.p[k])]));
}
export function unchangedOptional(f) { assert.deepEqual(optionalState(f), f.optional); checkModules(f); }
export function argv(f, { operationId = 'ingest-create-1', text = body, key = 'ingest-off-rule', project = f.a.id, type = 'decision' } = {}) {
  return ['remember', text, '--project', project, '--scope', 'project', '--channel', 'shared', '--type', type, '--key', key, '--title', 'quartzneedle decision', ...(operationId === null ? [] : ['--operation-id', operationId]), '--json'];
}
export function run(f, args, { binding, input = '' } = {}) {
  const env = isolatedEnv(f.root);
  if (binding !== undefined) env.AKS_PROJECT_ID = binding;
  const trace = path.join(f.root, `case-${f.records.length}.trace`);
  const command = f.traced ? '/usr/bin/strace' : process.execPath;
  const commandArgs = f.traced ? ['-f','-qq','-yy','-s','4096','-e','trace=%file','-o',trace,process.execPath,bin,...args] : [bin,...args];
  const child = spawnSync(command, commandArgs, { cwd: f.cwd, env, input, encoding: 'utf8', timeout: f.traced ? 10000 : 5000 });
  f.records.push({ args, env, input, status: child.status, stdout: child.stdout, stderr: child.stderr, trace: f.traced ? trace : null });
  assert.ifError(child.error); assert.equal(child.signal, null);
  unchangedOptional(f);
  return child;
}
export function cleanStderr(text) { return text.replace(/\(node:\d+\) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n/g, '').replace(/\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)\n/g, ''); }
export function success(child) { assert.equal(child.status, 0, child.stderr); assert.equal(cleanStderr(child.stderr), ''); return JSON.parse(child.stdout); }
export function failure(child, message) { assert.equal(child.status, 1, child.stderr); assert.equal(child.stdout, '', 'no premature success acknowledgement'); assert.equal(cleanStderr(child.stderr), `Error: ${message}\n`); }
export function mcp(f, binding, name, args) {
  const response = success(run(f, ['mcp'], { binding, input: JSON.stringify({ jsonrpc: '2.0', id: 17, method: 'tools/call', params: { name, arguments: args } }) + '\n' }));
  assert.deepEqual(Object.keys(response).sort(), ['id','jsonrpc','result']);
  assert.deepEqual(Object.keys(response.result), ['content']);
  assert.equal(response.id, 17); assert.equal(response.result.isError, undefined); assert.equal(response.result.content.length, 1);
  return response.result.content[0].text;
}
export const trigger = "CREATE TRIGGER fixture_ingest_ledger_abort BEFORE INSERT ON memory_operations WHEN NEW.id = 'ingest-fault-1' BEGIN SELECT RAISE(ABORT, 'fixture-ingest-ledger-abort'); END;";
export function installFault(f) { const db = connect(f); try { db.exec(trigger); } finally { db.close(); } }
export function assertCreated(f, result, start, end) {
  assert.equal(result.action, 'created'); const row = result.memory;
  assert.ok(Number.isInteger(row.id) && row.id > 0);
  for (const [key,value] of Object.entries({ project_id:f.a.id, scope:'project', channel:'shared', type:'decision', key:'ingest-off-rule', title:'quartzneedle decision', body:savedBody, source:'cli', status:'active', revision:1, evidence_count:1, confidence:0.8 })) assert.equal(row[key], value, key);
  for (const k of ['created_at','updated_at']) assert.ok(Number.isInteger(row[k]) && row[k] >= start && row[k] <= end, k);
  assert.ok(!JSON.stringify(result).includes(marker));
}
export function scenarios(f, name) {
  const before = snapshot(f);
  if (name === 'invalid') {
    for (const [options, error] of [[{project:'p_fixture_missing'},'Project not found: p_fixture_missing'],[{type:'not-a-native-type'},'Unknown type: not-a-native-type'],[{text:''},'No text. Example: aks remember "I prefer Pest" --scope global'],[{text:'   '},'No text. Example: aks remember "I prefer Pest" --scope global']]) {
      failure(run(f, argv(f, options), {input:''}), error); assert.deepEqual(snapshot(f), before);
    }
    return;
  }
  if (name === 'fault') {
    installFault(f); const baseline = snapshot(f);
    const args = argv(f,{operationId:'ingest-fault-1',key:'ingest-fault-rule'});
    failure(run(f,args), 'fixture-ingest-ledger-abort'); assert.deepEqual(snapshot(f),baseline);
    const db = connect(f);
    try { assert.deepEqual(db.prepare("SELECT rowid FROM memory_fts WHERE memory_fts MATCH 'quartzneedle'").all(),[]); db.exec('DROP TRIGGER fixture_ingest_ledger_abort'); } finally { db.close(); }
    const result = success(run(f,args)); assert.equal(result.action,'created'); assert.deepEqual(success(run(f,args)),result);
    const after = snapshot(f); assert.equal(after.memories.length,before.memories.length+1); assert.equal(after.memory_events.length,before.memory_events.length+1); assert.equal(after.memory_operations.length,1);
    return;
  }
  const start = Date.now(); const result = success(run(f,argv(f))); assertCreated(f,result,start,Date.now());
  const after = snapshot(f); const row = after.memories.find(r => r.id === result.memory.id);
  assert.deepEqual(row,result.memory); assert.equal(after.memories.length,before.memories.length+1);
  assert.deepEqual(after.memories.find(r => r.id === f.sentinel.id),before.memories.find(r => r.id === f.sentinel.id));
  const events = after.memory_events.filter(r => r.memory_id === row.id); assert.equal(events.length,1); assert.equal(events[0].action,'created'); assert.equal(events[0].actor,'user');
  assert.equal(after.memory_versions.length,0); assert.equal(after.memory_conflicts.length,0);
  assert.equal(after.memory_operations.length,1); assert.equal(after.memory_operations[0].id,'ingest-create-1'); assert.ok(after.memory_operations[0].request_hash); assert.deepEqual(JSON.parse(after.memory_operations[0].result),result);
  if (name === 'replay') {
    assert.deepEqual(success(run(f,argv(f))),result); assert.deepEqual(snapshot(f),after);
    failure(run(f,argv(f,{text:'quartzneedle changed fixture'})),'Operation ID already used with a different request'); assert.deepEqual(snapshot(f),after);
  }
  if (name === 'reinforce') {
    const next = success(run(f,argv(f,{operationId:'ingest-reinforce-2'})));
    assert.equal(next.action,'reinforced'); assert.equal(next.memory.id,row.id); assert.equal(next.memory.evidence_count,2); assert.ok(next.memory.updated_at >= row.updated_at);
    const reinforced = snapshot(f); assert.equal(reinforced.memories.length,after.memories.length); assert.equal(reinforced.memory_events.length,after.memory_events.length+1); assert.equal(reinforced.memory_events.at(-1).action,'reinforced'); assert.equal(reinforced.memory_versions.length,0); assert.equal(reinforced.memory_conflicts.length,0); assert.equal(reinforced.memory_operations.length,2); assert.deepEqual(JSON.parse(reinforced.memory_operations.find(r => r.id === 'ingest-reinforce-2').result),next);
    assert.deepEqual(success(run(f,argv(f,{operationId:'ingest-reinforce-2'}))),next); assert.deepEqual(snapshot(f),reinforced);
    const third = success(run(f,argv(f,{operationId:null}))); assert.equal(third.memory.evidence_count,3); assert.ok(third.memory.updated_at >= next.memory.updated_at);
    const final = snapshot(f); assert.equal(final.memory_operations.length,2); assert.equal(final.memory_events.length,reinforced.memory_events.length+1); assert.equal(final.memory_events.at(-1).action,'reinforced');
  }
  if (name === 'reads') {
    const get = mcp(f,f.a.id,'memory_get',{id:`m_${row.id}`});
    for (const value of [savedBody,row.key,row.title,`m_${row.id}`]) assert.ok(get.includes(value),value);
    assert.ok(!get.includes(marker)); assert.ok(!get.includes('betasentinel'));
    const recall = mcp(f,f.a.id,'memory_recall',{query:'quartzneedle',limit:10,maxTokens:0});
    for (const value of [savedBody,row.key,`m_${row.id}`,'показано 1 из 1']) assert.ok(recall.includes(value),value);
    assert.ok(!recall.includes(marker)); assert.ok(!recall.includes('betasentinel'));
    assert.equal(mcp(f,f.b.id,'memory_get',{id:`m_${row.id}`}), 'Not found.');
    assert.equal(mcp(f,f.b.id,'memory_recall',{query:'quartzneedle',maxTokens:0}), 'Nothing found.');
    assert.ok(mcp(f,f.b.id,'memory_get',{id:`m_${f.sentinel.id}`}).includes('betasentinel foreign fixture'));
    const beta = mcp(f,f.b.id,'memory_recall',{query:'betasentinel',maxTokens:0}); assert.ok(beta.includes(`m_${f.sentinel.id}`)); assert.ok(beta.includes('betasentinel foreign fixture')); assert.ok(beta.includes('показано 1 из 1'));
    assert.equal(mcp(f,f.a.id,'memory_recall',{query:'betasentinel',maxTokens:0}), 'Nothing found.');
    assert.deepEqual(snapshot(f),after);
  }
}
export function rollbackCompanion(f) {
  installFault(f); const db = connect(f);
  try {
    const before = snapshotDb(db);
    assert.throws(() => memoryCore.remember(db,{project:f.a.id,text:body,title:'quartzneedle decision',key:'ingest-fault-rule',operationId:'ingest-fault-1',privatePatterns:[marker]}),/fixture-ingest-ledger-abort/);
    // Load-bearing ordering: inspect this live connection before any BEGIN/close.
    const after = snapshotDb(db); f.snapshots.push(before, after);
    assert.deepEqual(after,before,'same-live-connection residual rows after rollback');
    assert.deepEqual(db.prepare("SELECT rowid FROM memory_fts WHERE memory_fts MATCH 'quartzneedle'").all(),[]);
    db.exec('BEGIN; ROLLBACK;');
  } finally { try { db.exec('ROLLBACK'); } catch {} db.close(); }
}

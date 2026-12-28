import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as tasks from '../../src/aks/tasks.mjs';
import { createKnowledgeStore } from '../../src/aks/api.mjs';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function makeDb(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-comments-'));
  const home = path.join(root, 'aks');
  const projectDir = path.join(root, 'project');
  fs.mkdirSync(path.join(projectDir, 'Reports'), { recursive: true });
  const p = paths({ home });
  const db = openMemory({ p });
  const ts = Date.now();
  db.prepare('INSERT INTO projects(id, path, name, code, domains, created_at, last_seen) VALUES(?,?,?,?,?,?,?)')
    .run('p_test', projectDir, 'Test Project', 'TST', '[]', ts, ts);
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get('p_test');
  const insertTask = db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, created_at, updated_at, revision)
    VALUES(?,?,?,?,?,?,?,?,?)`);
  insertTask.run('TST-1', project.id, 1, 'First task', 'in_progress', '[]', ts, ts, 1);
  insertTask.run('TST-2', project.id, 2, 'Second task', 'in_progress', '[]', ts, ts, 1);
  t.after(() => {
    try { db.close(); } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, home, projectDir, p, db, project };
}

function apiFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-comments-api-'));
  const home = path.join(root, 'aks');
  const dirA = path.join(root, 'alpha');
  const dirB = path.join(root, 'beta');
  fs.mkdirSync(path.join(dirA, 'Reports'), { recursive: true });
  fs.mkdirSync(path.join(dirB, 'Reports'), { recursive: true });
  fs.writeFileSync(path.join(dirA, 'Reports', 'api.txt'), 'API artifact\n');
  const store = createKnowledgeStore({ home });
  const a = store.bindProject({ serverId: 'srv', externalProjectId: 'a', name: 'Alpha', path: dirA, code: 'AAA' });
  const b = store.bindProject({ serverId: 'srv', externalProjectId: 'b', name: 'Beta', path: dirB, code: 'BBB' });
  const db = openMemory({ p: paths({ home }) });
  const ts = Date.now();
  const insertTask = db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, created_at, updated_at, revision)
    VALUES(?,?,?,?,?,?,?,?,?)`);
  insertTask.run('AAA-1', a.id, 1, 'Alpha task', 'in_progress', '[]', ts, ts, 1);
  insertTask.run('AAA-2', a.id, 2, 'Alpha second', 'in_progress', '[]', ts, ts, 1);
  insertTask.run('BBB-1', b.id, 1, 'Beta task', 'in_progress', '[]', ts, ts, 1);
  db.close();
  t.after(() => {
    try { store.close(); } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    home,
    dirA,
    dirB,
    store,
    a,
    b,
    ctxA: { projectId: a.id, agentId: 'agent-a', taskId: 'AAA-1' },
    ctxB: { projectId: b.id, agentId: 'agent-b', taskId: 'BBB-1' },
  };
}

function cliSandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-comments-cli-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'cli-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  const run = (args) => spawnSync(process.execPath, [bin, ...args], { cwd: project, env, encoding: 'utf8' });
  const json = (args) => {
    const result = run([...args, '--json']);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, project, run, json };
}

test('additive schema creates task_comments and task_artifacts on an existing database without losing data', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-schema-'));
  const home = path.join(root, 'aks');
  const p = paths({ home });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let db = openMemory({ p });
  const ts = Date.now();
  db.prepare('INSERT INTO projects(id, path, name, code, domains, created_at, last_seen) VALUES(?,?,?,?,?,?,?)')
    .run('p_legacy', null, 'Legacy', 'LEG', '[]', ts, ts);
  db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, created_at, updated_at, revision)
    VALUES('LEG-1', 'p_legacy', 1, 'Existing task', 'in_progress', '[]', ?, ?, 1)`).run(ts, ts);
  const taskSqlBefore = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='tasks'").get().sql;
  for (const table of ['task_comments', 'task_artifacts']) {
    const exists = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?").get(table);
    if (exists) db.exec(`DROP TABLE ${table}`);
  }
  db.close();

  db = openMemory({ p });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('task_comments','task_artifacts') ORDER BY name")
    .all().map((row) => row.name);
  assert.deepEqual(tables, ['task_artifacts', 'task_comments']);
  const task = db.prepare("SELECT * FROM tasks WHERE id='LEG-1'").get();
  assert.equal(task.description, 'Existing task');
  assert.equal(task.updated_at, ts);
  assert.equal(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='tasks'").get().sql, taskSqlBefore);

  for (const table of ['task_comments', 'task_artifacts']) {
    const fks = db.prepare(`PRAGMA foreign_key_list(${table})`).all();
    assert.ok(fks.some((fk) => fk.table === 'tasks' && fk.from === 'task_id' && fk.on_delete === 'CASCADE'), `${table} FK cascade`);
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    const source = cols.find((column) => column.name === 'source');
    assert.equal(source.notnull, 1, `${table}.source is NOT NULL`);
    assert.equal(String(source.dflt_value), "'local'", `${table}.source defaults to local`);
  }
  const commentCols = db.prepare('PRAGMA table_info(task_comments)').all().map((column) => column.name);
  for (const column of ['id', 'task_id', 'author', 'body', 'source', 'external_id', 'source_ref', 'created_at', 'updated_at']) {
    assert.ok(commentCols.includes(column), `task_comments missing ${column}`);
  }
  const artifactCols = db.prepare('PRAGMA table_info(task_artifacts)').all().map((column) => column.name);
  for (const column of ['id', 'task_id', 'name', 'kind', 'path', 'url', 'sha256', 'size', 'source', 'external_id', 'metadata', 'created_at', 'updated_at']) {
    assert.ok(artifactCols.includes(column), `task_artifacts missing ${column}`);
  }
  db.exec('DROP TABLE task_comments; DROP TABLE task_artifacts;');
  db.close();
  db = openMemory({ p });
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM tasks').get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name IN ('task_comments','task_artifacts')").get().c, 2);
  db.close();
});

test('unit task comments support add, list, update, delete, validation and cascade', (t) => {
  const { db, project } = makeDb(t);
  const first = tasks.addTaskComment(db, { project, taskId: 'TST-1', body: '  First comment\nsecond line  ', author: 'alice' });
  assert.equal(Object.getPrototypeOf(first), Object.prototype);
  assert.equal(first.task_id, 'TST-1');
  assert.equal(first.body, 'First comment\nsecond line');
  assert.equal(first.author, 'alice');
  assert.equal(first.source, 'local');
  assert.equal(first.external_id, null);
  assert.equal(first.source_ref, null);
  assert.ok(first.id > 0);
  assert.equal(typeof first.created_at, 'number');
  assert.equal(typeof first.updated_at, 'number');

  const second = tasks.addTaskComment(db, { project, taskId: 'TST-1', body: 'Second comment' });
  assert.equal(second.author, null);
  assert.ok(second.id > first.id);
  assert.deepEqual(tasks.listTaskComments(db, { project, taskId: 'TST-1' }).map((row) => row.id), [first.id, second.id]);
  assert.deepEqual(tasks.listTaskComments(db, { project, taskId: 'TST-2' }), []);

  assert.throws(() => tasks.addTaskComment(db, { project, taskId: 'TST-1', body: '   ' }), /body/i);
  assert.throws(() => tasks.addTaskComment(db, { project, taskId: 'TST-1', body: 'x'.repeat(20001) }), /too long/i);
  assert.throws(() => tasks.addTaskComment(db, { project, taskId: '', body: 'No task' }), /task id/i);
  assert.throws(() => tasks.addTaskComment(db, { project, taskId: 'TST-999', body: 'Missing task' }), /Task not found/i);

  const updated = tasks.updateTaskComment(db, { project, id: first.id, body: 'Edited comment', author: 'bob' });
  assert.equal(updated.id, first.id);
  assert.equal(updated.body, 'Edited comment');
  assert.equal(updated.author, 'bob');
  assert.equal(updated.task_id, 'TST-1');
  assert.ok(updated.updated_at > first.updated_at, 'update bumps updated_at');
  assert.throws(() => tasks.updateTaskComment(db, { project, id: first.id, body: '' }), /body/i);
  assert.throws(() => tasks.updateTaskComment(db, { project, id: first.id, taskId: 'TST-2', body: 'Wrong task' }), /another task|not found/i);
  assert.throws(() => tasks.updateTaskComment(db, { project, id: 9999, body: 'Missing' }), /not found/i);

  const removed = tasks.deleteTaskComment(db, { project, id: second.id });
  assert.deepEqual(removed, { deleted: true, id: second.id, task_id: 'TST-1' });
  assert.deepEqual(tasks.listTaskComments(db, { project, taskId: 'TST-1' }).map((row) => row.id), [first.id]);
  assert.throws(() => tasks.deleteTaskComment(db, { project, id: second.id }), /not found/i);
  assert.throws(() => tasks.deleteTaskComment(db, { project: { ...project, id: 'p_other' }, id: first.id }), /not found/i);

  tasks.addTaskComment(db, { project, taskId: 'TST-2', body: 'Cascade me' });
  db.prepare('DELETE FROM tasks WHERE id = ?').run('TST-2');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM task_comments WHERE task_id = ?').get('TST-2').c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM task_comments WHERE task_id = ?').get('TST-1').c, 1);
});

test('unit task artifacts compute sha256 and size safely and support CRUD', (t) => {
  const { db, project, projectDir, root } = makeDb(t);
  const content = 'artifact content\n';
  const relative = 'Reports/TST-1.md';
  fs.writeFileSync(path.join(projectDir, relative), content);
  const expectedHash = sha256(content);
  const expectedSize = Buffer.byteLength(content);

  const report = tasks.addTaskArtifact(db, {
    project, taskId: 'TST-1', name: 'Report', kind: 'report', path: relative, metadata: { source: 'test' },
  });
  assert.equal(Object.getPrototypeOf(report), Object.prototype);
  assert.equal(report.task_id, 'TST-1');
  assert.equal(report.name, 'Report');
  assert.equal(report.kind, 'report');
  assert.equal(report.path, relative);
  assert.equal(report.url, null);
  assert.equal(report.sha256, expectedHash);
  assert.equal(report.size, expectedSize);
  assert.equal(report.source, 'local');
  assert.equal(report.external_id, null);
  assert.deepEqual(report.metadata, { source: 'test' });

  const link = tasks.addTaskArtifact(db, {
    project, taskId: 'TST-1', name: 'Spec', kind: 'link', url: 'https://example.test/spec?a=1',
    metadata: { page: 3, tags: ['a'] },
  });
  assert.equal(link.path, null);
  assert.equal(link.url, 'https://example.test/spec?a=1');
  assert.equal(link.sha256, null);
  assert.equal(link.size, null);
  assert.deepEqual(link.metadata, { page: 3, tags: ['a'] });
  assert.deepEqual(tasks.listTaskArtifacts(db, { project, taskId: 'TST-1' }).map((row) => row.id), [report.id, link.id]);
  assert.deepEqual(tasks.listTaskArtifacts(db, { project, taskId: 'TST-2' }), []);

  const updatedContent = 'updated artifact content\n';
  const nextRelative = 'Reports/TST-1-v2.md';
  fs.writeFileSync(path.join(projectDir, nextRelative), updatedContent);
  const updated = tasks.updateTaskArtifact(db, {
    project, id: report.id, name: 'Report v2', kind: 'report-v2', path: nextRelative, metadata: { version: 2 },
  });
  assert.equal(updated.id, report.id);
  assert.equal(updated.name, 'Report v2');
  assert.equal(updated.kind, 'report-v2');
  assert.equal(updated.path, nextRelative);
  assert.equal(updated.sha256, sha256(updatedContent));
  assert.equal(updated.size, Buffer.byteLength(updatedContent));
  assert.deepEqual(updated.metadata, { version: 2 });
  assert.ok(updated.updated_at > report.updated_at, 'update bumps updated_at');

  assert.throws(() => tasks.addTaskArtifact(db, { project, taskId: 'TST-1', path: relative }), /name/i);
  assert.throws(() => tasks.addTaskArtifact(db, { project, taskId: 'TST-1', name: 'Nothing' }), /path or url/i);
  assert.throws(() => tasks.addTaskArtifact(db, { project, taskId: 'TST-1', name: 'Missing', path: 'Reports/missing.md' }), /not found/i);
  assert.throws(() => tasks.addTaskArtifact(db, { project, taskId: 'TST-1', name: 'Bad URL', url: 'not a url' }), /url/i);
  assert.throws(() => tasks.addTaskArtifact(db, { project, taskId: 'TST-1', name: 'Bad meta', url: 'https://example.test', metadata: ['x'] }), /metadata/i);
  assert.throws(() => tasks.addTaskArtifact(db, { project, taskId: 'TST-999', name: 'No task', url: 'https://example.test' }), /Task not found/i);
  assert.throws(() => tasks.addTaskArtifact(db, { project, taskId: 'TST-1', name: 'Directory', path: 'Reports' }), /regular file|not a file/i);

  fs.writeFileSync(path.join(root, 'outside.txt'), 'outside');
  assert.throws(() => tasks.addTaskArtifact(db, { project, taskId: 'TST-1', name: 'Escape', path: '../outside.txt' }), /project root|inside|outside/i);
  fs.symlinkSync(path.join(root, 'outside.txt'), path.join(projectDir, 'Reports', 'escape.txt'));
  assert.throws(() => tasks.addTaskArtifact(db, { project, taskId: 'TST-1', name: 'Symlink escape', path: 'Reports/escape.txt' }), /project root|inside|outside/i);

  const removed = tasks.deleteTaskArtifact(db, { project, id: link.id });
  assert.deepEqual(removed, { deleted: true, id: link.id, task_id: 'TST-1' });
  assert.deepEqual(tasks.listTaskArtifacts(db, { project, taskId: 'TST-1' }).map((row) => row.id), [report.id]);
  assert.throws(() => tasks.deleteTaskArtifact(db, { project, id: link.id }), /not found/i);
  assert.throws(() => tasks.deleteTaskArtifact(db, { project: { ...project, id: 'p_other' }, id: report.id }), /not found/i);

  tasks.addTaskArtifact(db, { project, taskId: 'TST-2', name: 'Cascade link', url: 'https://example.test/cascade' });
  db.prepare('DELETE FROM tasks WHERE id = ?').run('TST-2');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM task_artifacts WHERE task_id = ?').get('TST-2').c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM task_artifacts WHERE task_id = ?').get('TST-1').c, 1);
});

test('external comments and artifacts upsert idempotently for optional sync mirroring', (t) => {
  const { db, project, projectDir } = makeDb(t);
  const payload = {
    project, taskId: 'TST-1', body: 'Remote comment', author: 'jira-user',
    source: 'jira', externalId: '10001', sourceRef: 'https://jira.example/comment/10001',
  };
  const c1 = tasks.upsertTaskComment(db, payload);
  assert.equal(c1.source, 'jira');
  assert.equal(c1.external_id, '10001');
  assert.equal(c1.source_ref, 'https://jira.example/comment/10001');
  const same = tasks.upsertTaskComment(db, payload);
  assert.equal(same.id, c1.id);
  assert.equal(same.updated_at, c1.updated_at, 'identical upsert is a no-op');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM task_comments WHERE task_id = ?').get('TST-1').c, 1);

  const edited = tasks.upsertTaskComment(db, { ...payload, body: 'Remote comment edited' });
  assert.equal(edited.id, c1.id);
  assert.equal(edited.body, 'Remote comment edited');
  assert.ok(edited.updated_at > c1.updated_at);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM task_comments WHERE task_id = ?').get('TST-1').c, 1);
  const viaAdd = tasks.addTaskComment(db, { ...payload, body: 'Remote comment edited' });
  assert.equal(viaAdd.id, c1.id, 'add with externalId upserts by (task_id, source, external_id)');

  const otherTask = tasks.upsertTaskComment(db, { project, taskId: 'TST-2', body: 'Same external id other task', source: 'jira', externalId: '10001' });
  assert.notEqual(otherTask.id, c1.id);
  const otherSource = tasks.addTaskComment(db, { project, taskId: 'TST-1', body: 'Same id other source', source: 'github', externalId: '10001' });
  assert.notEqual(otherSource.id, c1.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM task_comments WHERE task_id = ?').get('TST-1').c, 2);
  assert.throws(() => tasks.upsertTaskComment(db, { project, taskId: 'TST-1', body: 'No external id' }), /external/i);

  fs.writeFileSync(path.join(projectDir, 'Reports', 'attachment.txt'), 'attachment body\n');
  const artifactPayload = {
    project, taskId: 'TST-1', name: 'Attachment', kind: 'file', path: 'Reports/attachment.txt',
    metadata: { attachment: true }, source: 'jira', externalId: 'att-1',
  };
  const a1 = tasks.upsertTaskArtifact(db, artifactPayload);
  assert.equal(a1.source, 'jira');
  assert.equal(a1.external_id, 'att-1');
  assert.equal(a1.sha256, sha256('attachment body\n'));
  assert.equal(a1.size, Buffer.byteLength('attachment body\n'));
  const aSame = tasks.upsertTaskArtifact(db, artifactPayload);
  assert.equal(aSame.id, a1.id);
  assert.equal(aSame.updated_at, a1.updated_at, 'identical artifact upsert is a no-op');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM task_artifacts WHERE task_id = ?').get('TST-1').c, 1);
  const aEdited = tasks.upsertTaskArtifact(db, { ...artifactPayload, name: 'Attachment v2', metadata: { attachment: 2 } });
  assert.equal(aEdited.id, a1.id);
  assert.equal(aEdited.name, 'Attachment v2');
  assert.deepEqual(aEdited.metadata, { attachment: 2 });
  assert.ok(aEdited.updated_at > a1.updated_at);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM task_artifacts WHERE task_id = ?').get('TST-1').c, 1);
  const otherTaskArtifact = tasks.upsertTaskArtifact(db, {
    project, taskId: 'TST-2', name: 'Attachment', url: 'https://example.test/a', source: 'jira', externalId: 'att-1',
  });
  assert.notEqual(otherTaskArtifact.id, a1.id);
  const otherSourceArtifact = tasks.addTaskArtifact(db, {
    project, taskId: 'TST-1', name: 'Attachment', url: 'https://example.test/a', source: 'github', externalId: 'att-1',
  });
  assert.notEqual(otherSourceArtifact.id, a1.id);
  assert.throws(() => tasks.upsertTaskArtifact(db, { project, taskId: 'TST-1', name: 'No external', url: 'https://example.test' }), /external/i);
});

test('API comments and artifacts enforce project scope and allowKeys', (t) => {
  const { store, ctxA, ctxB } = apiFixture(t);
  const before = store.taskGet(ctxA, { taskId: 'AAA-1' });

  const comment = store.taskCommentAdd(ctxA, { taskId: 'AAA-1', body: 'API comment', author: 'agent-a' });
  assert.equal(comment.task_id, 'AAA-1');
  assert.equal(comment.body, 'API comment');
  assert.equal(comment.author, 'agent-a');
  assert.equal(comment.source, 'local');
  assert.equal(comment.external_id, null);
  assert.deepEqual(JSON.parse(JSON.stringify(comment)), comment);
  assert.deepEqual(store.taskComments(ctxA, { taskId: 'AAA-1' }), [comment]);

  assert.throws(() => store.taskComments(ctxB, { taskId: 'AAA-1' }), /Task not found/i);
  assert.throws(() => store.taskCommentAdd(ctxB, { taskId: 'AAA-1', body: 'Hijack' }), /Task not found/i);
  assert.throws(() => store.taskCommentUpdate(ctxB, { id: comment.id, body: 'Hijack' }), /not found/i);
  assert.throws(() => store.taskCommentDelete(ctxB, { id: comment.id }), /not found/i);
  assert.throws(() => store.taskCommentUpdate(ctxA, { id: comment.id, taskId: 'AAA-2', body: 'Wrong task' }), /another task|not found/i);
  assert.throws(() => store.taskComments({}, { taskId: 'AAA-1' }), /project/i);
  assert.throws(() => store.taskComments(ctxA, { taskId: 'AAA-1', bogus: true }), /Unsupported parameter: bogus/i);
  assert.throws(() => store.taskCommentAdd(ctxA, { taskId: 'AAA-1', body: 'No', bogus: true }), /Unsupported parameter: bogus/i);
  assert.throws(() => store.taskCommentUpdate(ctxA, { id: comment.id, body: 'No', bogus: true }), /Unsupported parameter: bogus/i);
  assert.throws(() => store.taskCommentDelete(ctxA, { id: comment.id, bogus: true }), /Unsupported parameter: bogus/i);

  const updated = store.taskCommentUpdate(ctxA, { id: comment.id, taskId: 'AAA-1', body: 'API comment updated' });
  assert.equal(updated.body, 'API comment updated');
  assert.equal(updated.author, 'agent-a');

  const ext1 = store.taskCommentAdd(ctxA, {
    taskId: 'AAA-1', body: 'Synced', source: 'jira', externalId: 'ext-1', sourceRef: 'https://jira.example/1',
  });
  const ext2 = store.taskCommentAdd(ctxA, {
    taskId: 'AAA-1', body: 'Synced', source: 'jira', external_id: 'ext-1', source_ref: 'https://jira.example/1',
  });
  assert.equal(ext2.id, ext1.id);
  assert.equal(store.taskComments(ctxA, { taskId: 'AAA-1' }).length, 2);

  const artifact = store.taskArtifactAdd(ctxA, {
    taskId: 'AAA-1', name: 'API report', kind: 'report', path: 'Reports/api.txt', metadata: { api: true },
  });
  assert.equal(artifact.task_id, 'AAA-1');
  assert.equal(artifact.path, 'Reports/api.txt');
  assert.equal(artifact.sha256, sha256('API artifact\n'));
  assert.equal(artifact.size, Buffer.byteLength('API artifact\n'));
  assert.deepEqual(artifact.metadata, { api: true });
  assert.deepEqual(JSON.parse(JSON.stringify(artifact)), artifact);
  assert.deepEqual(store.taskArtifacts(ctxA, { taskId: 'AAA-1' }), [artifact]);

  assert.throws(() => store.taskArtifacts(ctxB, { taskId: 'AAA-1' }), /Task not found/i);
  assert.throws(() => store.taskArtifactAdd(ctxB, { taskId: 'AAA-1', name: 'Hijack', url: 'https://example.test' }), /Task not found/i);
  assert.throws(() => store.taskArtifactUpdate(ctxB, { id: artifact.id, name: 'Hijack' }), /not found/i);
  assert.throws(() => store.taskArtifactDelete(ctxB, { id: artifact.id }), /not found/i);
  assert.throws(() => store.taskArtifacts(ctxA, { taskId: 'AAA-1', bogus: true }), /Unsupported parameter: bogus/i);
  assert.throws(() => store.taskArtifactAdd(ctxA, { taskId: 'AAA-1', name: 'No', url: 'https://example.test', bogus: true }), /Unsupported parameter: bogus/i);
  assert.throws(() => store.taskArtifactUpdate(ctxA, { id: artifact.id, name: 'No', bogus: true }), /Unsupported parameter: bogus/i);
  assert.throws(() => store.taskArtifactDelete(ctxA, { id: artifact.id, bogus: true }), /Unsupported parameter: bogus/i);

  const updatedArtifact = store.taskArtifactUpdate(ctxA, {
    id: artifact.id, taskId: 'AAA-1', name: 'API report v2', metadata: { api: 2 },
  });
  assert.equal(updatedArtifact.name, 'API report v2');
  assert.deepEqual(updatedArtifact.metadata, { api: 2 });
  assert.equal(updatedArtifact.path, 'Reports/api.txt');

  const extArtifact1 = store.taskArtifactAdd(ctxA, {
    taskId: 'AAA-1', name: 'Synced link', url: 'https://example.test/doc', source: 'confluence', externalId: 'page-1',
  });
  const extArtifact2 = store.taskArtifactAdd(ctxA, {
    taskId: 'AAA-1', name: 'Synced link', url: 'https://example.test/doc', source: 'confluence', external_id: 'page-1',
  });
  assert.equal(extArtifact2.id, extArtifact1.id);
  assert.equal(store.taskArtifacts(ctxA, { taskId: 'AAA-1' }).length, 2);

  assert.deepEqual(store.taskCommentDelete(ctxA, { id: ext1.id }), { deleted: true, id: ext1.id, task_id: 'AAA-1' });
  assert.deepEqual(store.taskArtifactDelete(ctxA, { id: extArtifact1.id }), { deleted: true, id: extArtifact1.id, task_id: 'AAA-1' });
  const after = store.taskGet(ctxA, { taskId: 'AAA-1' });
  assert.equal(after.updated_at, before.updated_at);
  assert.equal(after.revision, before.revision);
  assert.equal(Object.hasOwn(after, 'comments'), false);
  assert.equal(Object.hasOwn(after, 'artifacts'), false);
});

test('CLI comments and artifacts support JSON, text, delete confirmation and help', (t) => {
  const s = cliSandbox(t);
  s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  s.json(['project', 'init', '--code', 'CLI']);
  const started = s.json(['task', 'start', 'CLI docs task', '--kind', 'docs']);
  const taskId = started.task.id;
  fs.mkdirSync(path.join(s.project, 'Reports'), { recursive: true });
  fs.writeFileSync(path.join(s.project, 'Reports', 'cli.txt'), 'CLI artifact\n');

  const help = s.run(['help', 'task']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /task comment add/);
  assert.match(help.stdout, /task artifact add/);

  const textAdd = s.run(['task', 'comment', 'add', taskId, '--body', 'CLI comment', '--author', 'tester']);
  assert.equal(textAdd.status, 0, textAdd.stderr);
  assert.match(textAdd.stdout, new RegExp(`Comment \\d+ added to ${taskId}`));
  const added = s.json(['task', 'comment', 'add', taskId, '--body', 'Second CLI comment']);
  assert.equal(added.task_id, taskId);
  assert.equal(added.body, 'Second CLI comment');
  assert.equal(added.author, null);
  assert.equal(added.source, 'local');
  assert.equal(s.json(['task', 'comment', 'list', taskId]).length, 2);
  const listText = s.run(['task', 'comment', 'list', taskId]);
  assert.equal(listText.status, 0, listText.stderr);
  assert.match(listText.stdout, /CLI comment/);
  assert.match(listText.stdout, /Second CLI comment/);

  const updated = s.json(['task', 'comment', 'update', String(added.id), '--body', 'Updated CLI comment', '--author', 'editor']);
  assert.equal(updated.body, 'Updated CLI comment');
  assert.equal(updated.author, 'editor');
  const updateText = s.run(['task', 'comment', 'update', String(added.id), '--body', 'Updated CLI comment 2']);
  assert.equal(updateText.status, 0, updateText.stderr);
  assert.match(updateText.stdout, new RegExp(`Comment ${added.id} updated`));

  const ext1 = s.json(['task', 'comment', 'add', taskId, '--body', 'Remote CLI', '--source', 'jira', '--external-id', 'cli-ext-1', '--source-ref', 'https://jira.example/1']);
  const ext2 = s.json(['task', 'comment', 'add', taskId, '--body', 'Remote CLI', '--source', 'jira', '--external-id', 'cli-ext-1', '--source-ref', 'https://jira.example/1']);
  assert.equal(ext1.id, ext2.id);

  const deniedCommentDelete = s.run(['task', 'comment', 'delete', String(ext1.id), '--json']);
  assert.notEqual(deniedCommentDelete.status, 0);
  assert.match(`${deniedCommentDelete.stdout}\n${deniedCommentDelete.stderr}`, /--yes/);
  assert.ok(s.json(['task', 'comment', 'list', taskId]).some((row) => row.id === ext1.id));
  const deletedComment = s.json(['task', 'comment', 'delete', String(ext1.id), '--yes']);
  assert.equal(deletedComment.deleted, true);
  assert.equal(deletedComment.id, ext1.id);

  const artText = s.run(['task', 'artifact', 'add', taskId, '--path', 'Reports/cli.txt', '--name', 'CLI report', '--kind', 'report']);
  assert.equal(artText.status, 0, artText.stderr);
  assert.match(artText.stdout, new RegExp(`Artifact \\d+ added to ${taskId}`));
  const art = s.json(['task', 'artifact', 'add', taskId, '--url', 'https://example.test/spec', '--name', 'CLI link', '--metadata', '{"page":4}']);
  assert.equal(art.url, 'https://example.test/spec');
  assert.equal(art.name, 'CLI link');
  assert.deepEqual(art.metadata, { page: 4 });
  const artifacts = s.json(['task', 'artifact', 'list', taskId]);
  assert.equal(artifacts.length, 2);
  const reportArtifact = artifacts.find((row) => row.name === 'CLI report');
  assert.equal(reportArtifact.sha256, sha256('CLI artifact\n'));
  assert.equal(reportArtifact.size, Buffer.byteLength('CLI artifact\n'));
  assert.equal(reportArtifact.kind, 'report');
  const artListText = s.run(['task', 'artifact', 'list', taskId]);
  assert.equal(artListText.status, 0, artListText.stderr);
  assert.match(artListText.stdout, /CLI report/);
  assert.match(artListText.stdout, /CLI link/);
  const artUpdated = s.json(['task', 'artifact', 'update', String(art.id), '--name', 'CLI link v2', '--kind', 'link']);
  assert.equal(artUpdated.name, 'CLI link v2');
  assert.equal(artUpdated.kind, 'link');

  const deniedArtifactDelete = s.run(['task', 'artifact', 'delete', String(art.id)]);
  assert.notEqual(deniedArtifactDelete.status, 0);
  assert.match(`${deniedArtifactDelete.stdout}\n${deniedArtifactDelete.stderr}`, /--yes/);
  const deletedArtifact = s.json(['task', 'artifact', 'delete', String(art.id), '--yes']);
  assert.equal(deletedArtifact.deleted, true);
  const deleteText = s.run(['task', 'artifact', 'delete', String(reportArtifact.id), '--yes']);
  assert.equal(deleteText.status, 0, deleteText.stderr);
  assert.match(deleteText.stdout, new RegExp(`Artifact ${reportArtifact.id} deleted from ${taskId}`));
  assert.deepEqual(s.json(['task', 'artifact', 'list', taskId]), []);

  const badComment = s.run(['task', 'comment', 'add', taskId, '--body', '   ']);
  assert.notEqual(badComment.status, 0);
  assert.match(badComment.stderr, /body/i);
  const badArtifact = s.run(['task', 'artifact', 'add', taskId, '--path', 'Reports/missing.txt', '--name', 'Missing']);
  assert.notEqual(badArtifact.status, 0);
  assert.match(badArtifact.stderr, /not found|missing/i);
  const badCommand = s.run(['task', 'comment', 'bogus', taskId]);
  assert.notEqual(badCommand.status, 0);
  assert.match(badCommand.stderr, /Unknown task comment command/);
  const shown = s.json(['task', 'show', taskId]);
  assert.equal(shown.id, taskId);
  assert.equal(Object.hasOwn(shown, 'comments'), false);
  assert.equal(Object.hasOwn(shown, 'artifacts'), false);
});

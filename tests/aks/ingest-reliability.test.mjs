import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-ingest-reliability-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'ingest-reliability-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  delete env.OPENCODE_DB;
  const run = (args, { cwd = project, env: extraEnv } = {}) =>
    spawnSync(process.execPath, [bin, ...args], {
      cwd,
      env: { ...env, ...extraEnv },
      encoding: 'utf8',
    });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed:\nstatus=${result.status}\nstdout=${result.stdout}\nstderr=${result.stderr}`);
    return JSON.parse(result.stdout);
  };
  const init = () => json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  const openDb = (file, options = { readOnly: true }) => new DatabaseSync(path.join(aksHome, 'data', file), options);
  return {
    root, home, aksHome, project, env, run, json, init, openDb,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function makeOpencodeDb(file, sessions) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT, name TEXT);
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT, directory TEXT, title TEXT, model TEXT, tokens_input INTEGER DEFAULT 0, tokens_output INTEGER DEFAULT 0, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
    CREATE TABLE session_part (message_id TEXT, ordinal INTEGER, type TEXT, data TEXT);
  `);
  for (const session of sessions) {
    db.prepare('INSERT OR IGNORE INTO project(id, worktree, name) VALUES(?,?,?)')
      .run(session.projectId, session.directory, session.projectName);
    db.prepare('INSERT INTO session_v2(id, project_id, directory, title, model, time_created, time_updated) VALUES(?,?,?,?,?,?,?)')
      .run(session.id, session.projectId, session.directory, session.title, 'model', 1000, 2000);
    db.prepare('INSERT INTO session_message(id, session_id, type, seq, time_created, data) VALUES(?,?,?,?,?,?)')
      .run(`${session.id}-u`, session.id, 'user', 1, 1000, JSON.stringify({ text: session.userText }));
  }
  db.close();
}

function writeClaudeTranscript(home, project, sessionId) {
  const file = path.join(home, '.claude', 'projects', '-tmp-demo', `${sessionId}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    JSON.stringify({ type: 'user', sessionId, cwd: project, message: { content: 'Claude decision text' }, timestamp: '2026-02-01T00:00:00Z' }),
    JSON.stringify({ type: 'assistant', sessionId, cwd: project, message: { content: [{ type: 'text', text: 'Claude answer text' }] }, timestamp: '2026-02-01T00:00:01Z' }),
  ].join('\n') + '\n');
  return file;
}

function writeCodexRollout(home, project, sessionId) {
  const file = path.join(home, '.codex', 'sessions', '2026', '12', '22', `rollout-${sessionId}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    JSON.stringify({ timestamp: '2026-12-22T09:39:52.000Z', type: 'session_meta', payload: { session_id: sessionId, cwd: project } }),
    JSON.stringify({ timestamp: '2026-12-22T09:39:54.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Codex asks about exports' }] } }),
    JSON.stringify({ timestamp: '2026-12-22T09:39:55.000Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"cmd":"ls"}' } }),
    JSON.stringify({ timestamp: '2026-12-22T09:39:56.000Z', type: 'response_item', payload: { type: 'function_call_output', output: 'ok' } }),
    JSON.stringify({ timestamp: '2026-12-22T09:39:57.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Codex keeps CSV exports' }] } }),
  ].join('\n') + '\n');
  return file;
}

function writePiSession(home, project, sessionId) {
  const file = path.join(home, '.pi', 'agent', 'sessions', '--tmp-demo--', `2026-12-20T19-09-14-998Z_${sessionId}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    JSON.stringify({ type: 'session', version: 3, id: sessionId, timestamp: '2026-12-20T19:09:14.998Z', cwd: project }),
    JSON.stringify({ type: 'model_change', id: 'model-1', timestamp: '2026-12-20T19:09:17.591Z', provider: 'demo', modelId: 'demo-model' }),
    JSON.stringify({ type: 'message', id: 'p1', timestamp: '2026-12-20T19:09:21.375Z', message: { role: 'system', content: 'ignore system prompt' } }),
    JSON.stringify({ type: 'message', id: 'p2', timestamp: '2026-12-20T19:09:22.000Z', message: { role: 'user', content: [{ type: 'text', text: 'Pi asks about deploy' }] } }),
    JSON.stringify({ type: 'message', id: 'p3', timestamp: '2026-12-20T19:09:27.377Z', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'skip thinking' }, { type: 'text', text: 'Pi resolved deploy' }] } }),
  ].join('\n') + '\n');
  return file;
}

test('ingest --all isolates archived path collision, auto-discovers Claude/Codex/Pi, and is idempotent', () => {
  const s = sandbox();
  try {
    s.init();
    const archivedPath = path.join(s.root, 'claude-mem-opencode-mAn8Vz');
    const memory = s.openDb('aks.db', { readOnly: false });
    try {
      memory.prepare(`
        INSERT INTO projects(id, path, name, domains, private, archived_at, created_at, last_seen)
        VALUES(?,?,?,?,?,?,?,?)
      `).run('legacy_archived_open', archivedPath, 'archived-open', '[]', 0, 1000, 1000, 1000);
    } finally {
      memory.close();
    }
    const opencodeDb = path.join(s.home, '.local', 'share', 'opencode', 'opencode.db');
    makeOpencodeDb(opencodeDb, [
      {
        id: 'ses-archived', projectId: 'prj-archived', directory: archivedPath, projectName: 'archived-open',
        title: 'Archived session', userText: 'Archived OpenCode turn',
      },
      {
        id: 'ses-active', projectId: 'prj-active', directory: s.project, projectName: 'project',
        title: 'Active session', userText: 'Active OpenCode turn',
      },
    ]);
    const claudeFile = writeClaudeTranscript(s.home, s.project, 'claude-auto-1');
    const codexFile = writeCodexRollout(s.home, s.project, 'codex-auto-1');
    const piFile = writePiSession(s.home, s.project, 'pi-auto-1');

    const first = s.run(['ingest', '--all', '--json']);
    assert.equal(first.status, 0, `AKS-51 RED: ingest --all must not abort on archived path collision:\nstatus=${first.status}\nstdout=${first.stdout}\nstderr=${first.stderr}`);
    const result = JSON.parse(first.stdout);
    assert.equal(result.opencode.errors, undefined, 'no opencode session errors expected after archived path reuse');
    assert.equal(result.claudeCode.skipped, undefined, 'Claude Code must be discovered without --file');
    assert.ok(result.claudeCode.turns >= 2, `Claude Code turns expected, got ${JSON.stringify(result.claudeCode)}`);
    assert.ok(result.codex.turns >= 4, `Codex turns expected, got ${JSON.stringify(result.codex)}`);
    assert.ok(result.pi.turns >= 2, `Pi turns expected, got ${JSON.stringify(result.pi)}`);

    const history = s.openDb('history.db');
    let firstCounts;
    try {
      const archivedSession = history.prepare("SELECT * FROM sessions WHERE id = 'ses-archived'").get();
      assert.ok(archivedSession, 'OpenCode session at archived path must be imported');
      assert.equal(archivedSession.project_id, 'legacy_archived_open');
      assert.ok(history.prepare("SELECT 1 FROM turns WHERE session_id = 'ses-active'").get(), 'active OpenCode session must be imported');
      assert.equal(history.prepare("SELECT COUNT(*) AS count FROM turns WHERE agent = 'claude-code'").get().count, 2);
      const codexTurns = history.prepare("SELECT role, text FROM turns WHERE agent = 'codex' ORDER BY ts, id").all();
      assert.equal(codexTurns.length, 4, `Codex must be stored with agent=codex: ${JSON.stringify(codexTurns)}`);
      assert.match(codexTurns.find((row) => row.role === 'user').text, /Codex asks about exports/);
      assert.ok(history.prepare("SELECT 1 FROM sessions WHERE agent = 'codex'").get(), 'Codex session row expected');
      const piTurns = history.prepare("SELECT role, text FROM turns WHERE agent = 'pi' ORDER BY ts, id").all();
      assert.equal(piTurns.length, 2, `Pi must be parsed into turns: ${JSON.stringify(piTurns)}`);
      assert.deepEqual(piTurns.map((row) => row.role), ['user', 'assistant']);
      assert.match(piTurns[0].text, /Pi asks about deploy/);
      assert.match(piTurns[1].text, /Pi resolved deploy/);
      assert.ok(!piTurns.some((row) => /ignore system prompt|skip thinking/.test(row.text)), 'system/thinking lines must not become turns');
      assert.ok(history.prepare("SELECT 1 FROM sessions WHERE agent = 'pi'").get(), 'Pi session row expected');
      firstCounts = {
        sessions: history.prepare('SELECT COUNT(*) AS count FROM sessions').get().count,
        turns: history.prepare('SELECT COUNT(*) AS count FROM turns').get().count,
      };
    } finally {
      history.close();
    }

    const second = s.run(['ingest', '--all', '--json']);
    assert.equal(second.status, 0, `repeat ingest --all failed:\n${second.stderr}\n${second.stdout}`);
    const repeat = JSON.parse(second.stdout);
    assert.equal(repeat.opencode.turns, 0, 'repeat OpenCode ingest must not insert turns');
    assert.equal(repeat.claudeCode.turns, 0, 'repeat Claude Code ingest must not insert turns');
    assert.equal(repeat.codex.turns, 0, 'repeat Codex ingest must not insert turns');
    assert.equal(repeat.pi.turns, 0, 'repeat Pi ingest must not insert turns');
    const historyAfter = s.openDb('history.db');
    try {
      assert.deepEqual({
        sessions: historyAfter.prepare('SELECT COUNT(*) AS count FROM sessions').get().count,
        turns: historyAfter.prepare('SELECT COUNT(*) AS count FROM turns').get().count,
      }, firstCounts, 'repeat ingest must be idempotent');
    } finally {
      historyAfter.close();
    }
    const memoryAfter = s.openDb('aks.db');
    try {
      assert.equal(memoryAfter.prepare('SELECT COUNT(*) AS count FROM projects WHERE path = ?').get(archivedPath).count, 1, 'archived project path must not be duplicated');
    } finally {
      memoryAfter.close();
    }
    for (const file of [claudeFile, codexFile, piFile]) assert.ok(fs.existsSync(file));
  } finally {
    s.cleanup();
  }
});

test('ingest --all isolates one bad OpenCode session and still imports other sources', () => {
  const s = sandbox();
  try {
    s.init();
    const opencodeDb = path.join(s.home, '.local', 'share', 'opencode', 'opencode.db');
    makeOpencodeDb(opencodeDb, [
      {
        id: 'bad-session', projectId: 'prj-active', directory: s.project, projectName: 'project',
        title: 'Bad session', userText: 'This session triggers a database error',
      },
      {
        id: 'good-session', projectId: 'prj-active', directory: s.project, projectName: 'project',
        title: 'Good session', userText: 'Good OpenCode turn must survive',
      },
    ]);
    const history = s.openDb('history.db', { readOnly: false });
    try {
      history.exec(`
        CREATE TRIGGER fail_bad_session BEFORE INSERT ON sessions
        WHEN NEW.id = 'bad-session'
        BEGIN
          SELECT RAISE(ABORT, 'AKS-51 bad session boom');
        END;
      `);
    } finally {
      history.close();
    }
    writeClaudeTranscript(s.home, s.project, 'claude-after-bad-session');

    const result = s.run(['ingest', '--all', '--json']);
    assert.equal(result.status, 1, `AKS-51 RED: failed source must produce non-zero exit code:\nstdout=${result.stdout}\nstderr=${result.stderr}`);
    const parsed = JSON.parse(result.stdout);
    assert.ok(Array.isArray(parsed.opencode.errors) && parsed.opencode.errors.length >= 1, `source error must be visible in report: ${JSON.stringify(parsed.opencode)}`);
    assert.match(parsed.opencode.errors[0].error, /AKS-51 bad session boom/);
    assert.equal(parsed.opencode.errors[0].session, 'bad-session');
    assert.ok(parsed.claudeCode.turns >= 2, `other sources must still import: ${JSON.stringify(parsed.claudeCode)}`);

    const db = s.openDb('history.db');
    try {
      assert.ok(db.prepare("SELECT 1 FROM turns WHERE session_id = 'good-session'").get(), 'good OpenCode session must be imported');
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM turns WHERE session_id = 'bad-session'").get().count, 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM turns WHERE agent = 'claude-code'").get().count, 2);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('ingest --all reports unsupported Pi transcript format instead of silent zero', () => {
  const s = sandbox();
  try {
    s.init();
    const piFile = path.join(s.home, '.pi', 'agent', 'sessions', '--tmp-demo--', 'unsupported.jsonl');
    fs.mkdirSync(path.dirname(piFile), { recursive: true });
    fs.writeFileSync(piFile, `${JSON.stringify({ type: 'unknown-format', payload: { text: 'not a Pi message' } })}\n`);

    const result = s.run(['ingest', '--all', '--json']);
    assert.equal(result.status, 1, `AKS-51 RED: unsupported Pi format must fail visibly:\nstdout=${result.stdout}\nstderr=${result.stderr}`);
    const parsed = JSON.parse(result.stdout);
    assert.ok(Array.isArray(parsed.pi.errors) && parsed.pi.errors.length >= 1, `Pi unsupported format must be reported: ${JSON.stringify(parsed.pi)}`);
    assert.match(parsed.pi.errors[0].error, /unsupported pi transcript format/i);
  } finally {
    s.cleanup();
  }
});

test('ingest --all reports a broken source while importing healthy sources', () => {
  const s = sandbox();
  try {
    s.init();
    const opencodeDb = path.join(s.home, '.local', 'share', 'opencode', 'opencode.db');
    fs.mkdirSync(path.dirname(opencodeDb), { recursive: true });
    const broken = new DatabaseSync(opencodeDb);
    broken.exec('CREATE TABLE unrelated (id TEXT)');
    broken.close();
    writeClaudeTranscript(s.home, s.project, 'claude-healthy-source');

    const result = s.run(['ingest', '--all', '--json']);
    assert.equal(result.status, 1, `AKS-51 RED: broken source must return failure code:\nstdout=${result.stdout}\nstderr=${result.stderr}`);
    const parsed = JSON.parse(result.stdout);
    assert.ok(parsed.opencode.error, `opencode failure must be reported: ${JSON.stringify(parsed.opencode)}`);
    assert.match(parsed.opencode.error, /session_v2|no such table/i);
    assert.equal(parsed.claudeCode.skipped, undefined);
    assert.ok(parsed.claudeCode.turns >= 2, `healthy source must still import: ${JSON.stringify(parsed.claudeCode)}`);
    const db = s.openDb('history.db');
    try {
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM turns WHERE agent = 'claude-code'").get().count, 2);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

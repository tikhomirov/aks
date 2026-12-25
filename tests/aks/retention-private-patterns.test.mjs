import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
const DAY = 86400000;

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-retention-private-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'retention-private-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  delete env.OPENCODE_DB;
  const run = (args, { cwd = project } = {}) =>
    spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed:\nstatus=${result.status}\nstdout=${result.stdout}\nstderr=${result.stderr}`);
    return JSON.parse(result.stdout);
  };
  const init = () => json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  const configFile = path.join(aksHome, 'config', 'config.json');
  const configure = (patch) => {
    const current = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : {};
    fs.writeFileSync(configFile, `${JSON.stringify({ ...current, ...patch }, null, 2)}\n`);
  };
  const openMemoryDb = (options = { readOnly: false }) => new DatabaseSync(path.join(aksHome, 'data', 'aks.db'), options);
  const openHistoryDb = (options = { readOnly: false }) => new DatabaseSync(path.join(aksHome, 'data', 'history.db'), options);
  return { root, home, aksHome, project, run, json, init, configure, configFile, openMemoryDb, openHistoryDb, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('privatePatterns redact memory, history and reflect candidates before they reach SQLite', () => {
  const s = sandbox();
  try {
    s.init();
    s.configure({ privatePatterns: ['SECRET-[0-9]+', '/PRIVATE[-_][a-z]+/i'] });
    const forbidden = ['SECRET-12345', 'SECRET-99999', 'private_case', 'SECRET-54321', 'private_token', 'SECRET-24680'];

    const saved = s.json([
      'remember',
      'Remember: deploy with SECRET-12345 and private_case, key sk-1234567890abcdefghijklmnopqrstuv',
      '--scope', 'global', '--type', 'fact', '--key', 'private.case.secret', '--title', 'Title SECRET-99999',
    ]);
    assert.doesNotMatch(saved.memory.body, /SECRET-12345|private_case|sk-1234567890abcdefghijklmnopqrstuv/, 'AKS-54 RED: memory body must be redacted with privatePatterns and built-in patterns');
    assert.match(saved.memory.body, /\[REDACTED\]/, 'AKS-54 RED: redaction marker must be visible');
    assert.doesNotMatch(saved.memory.title, /SECRET-99999/, 'AKS-54 RED: memory title must be redacted');

    let db = s.openMemoryDb({ readOnly: true });
    try {
      const rows = db.prepare('SELECT key, title, body, metadata FROM memories').all();
      const dump = rows.map((row) => `${row.key}\n${row.title}\n${row.body}\n${row.metadata ?? ''}`).join('\n');
      for (const value of forbidden) assert.ok(!dump.includes(value), `AKS-54 RED: memory DB contains unredacted ${value}`);
      const events = db.prepare('SELECT note FROM memory_events').all().map((row) => row.note ?? '').join('\n');
      for (const value of forbidden) assert.ok(!events.includes(value), `AKS-54 RED: memory event contains unredacted ${value}`);
    } finally {
      db.close();
    }

    const transcript = path.join(s.root, 'claude-private.jsonl');
    fs.writeFileSync(transcript, [
      JSON.stringify({ type: 'user', sessionId: 'claude-private-1', cwd: s.project, message: { content: 'Use SECRET-54321 and private_token for deployment.' }, timestamp: '2026-03-01T00:00:00Z' }),
      JSON.stringify({ type: 'assistant', sessionId: 'claude-private-1', cwd: s.project, message: { content: [{ type: 'text', text: 'Noted SECRET-99999.' }] }, timestamp: '2026-03-01T00:00:01Z' }),
      JSON.stringify({ type: 'user', sessionId: 'claude-private-1', cwd: s.project, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'tool output SECRET-12345' }] }, timestamp: '2026-03-01T00:00:02Z' }),
    ].join('\n') + '\n');
    const ingested = s.run(['ingest', '--claude-code', '--file', transcript]);
    assert.equal(ingested.status, 0, `AKS-54 RED: ingest failed:\n${ingested.stdout}\n${ingested.stderr}`);

    let historyDb = s.openHistoryDb({ readOnly: true });
    try {
      const sessions = historyDb.prepare('SELECT title, summary FROM sessions').all();
      const turns = historyDb.prepare('SELECT text FROM turns').all();
      const dump = [...sessions.map((row) => `${row.title ?? ''}\n${row.summary ?? ''}`), ...turns.map((row) => row.text)].join('\n');
      for (const value of ['SECRET-54321', 'private_token', 'SECRET-99999', 'SECRET-12345']) {
        assert.ok(!dump.includes(value), `AKS-54 RED: history DB contains unredacted ${value}`);
      }
      assert.match(dump, /\[REDACTED\]/, 'AKS-54 RED: history must contain redaction marker');
    } finally {
      historyDb.close();
    }

    historyDb = s.openHistoryDb();
    try {
      historyDb.prepare("INSERT INTO sessions(id, agent, created_at) VALUES(?,?,?)").run('legacy-private', 'claude-code', Date.now());
      historyDb.prepare('INSERT INTO turns(session_id, agent, role, text, ts, hash) VALUES(?,?,?,?,?,?)')
        .run('legacy-private', 'claude-code', 'user', 'Remember: we always choose SECRET-24680 for production.', Date.now(), 'legacy-private-hash');
    } finally {
      historyDb.close();
    }

    const dry = s.json(['reflect', '--dry-run']);
    assert.ok(dry.candidates.length > 0, 'AKS-54 RED: reflect must produce a candidate from the legacy turn');
    const dryText = JSON.stringify(dry.candidates);
    for (const value of forbidden) assert.ok(!dryText.includes(value), `AKS-54 RED: reflect dry-run candidate leaks ${value}`);
    assert.match(dryText, /\[REDACTED\]/, 'AKS-54 RED: reflect candidate must be redacted');

    const applied = s.json(['reflect']);
    assert.ok(applied.created > 0, 'AKS-54 RED: reflect must store a candidate');
    db = s.openMemoryDb({ readOnly: true });
    try {
      const dump = db.prepare('SELECT key, title, body, metadata FROM memories').all()
        .map((row) => `${row.key}\n${row.title}\n${row.body}\n${row.metadata ?? ''}`).join('\n');
      for (const value of forbidden) assert.ok(!dump.includes(value), `AKS-54 RED: reflect stored unredacted ${value}`);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('retentionDays archives old memories and deletes old history turns during maintain, keeping tasks and projects', () => {
  const s = sandbox();
  try {
    s.init();
    s.configure({ retentionDays: 30 });
    const recent = s.json(['remember', 'Recent active fact', '--scope', 'global', '--type', 'fact', '--key', 'recent.fact']);
    const old = s.json(['remember', 'Old active fact', '--scope', 'global', '--type', 'fact', '--key', 'old.fact']);
    const oldTs = Date.now() - 60 * DAY;

    let db = s.openMemoryDb();
    try {
      db.prepare('UPDATE memories SET created_at = ?, updated_at = ? WHERE id = ?').run(oldTs, oldTs, old.memory.id);
      db.prepare(`
        INSERT INTO projects(id, path, name, domains, created_at, last_seen)
        VALUES('p_old', '/tmp/aks-old-project', 'old-project', '[]', ?, ?)
      `).run(oldTs, oldTs);
      db.prepare(`
        INSERT INTO tasks(id, project_id, number, description, status, tags, created_at, updated_at)
        VALUES('OLD-1', 'p_old', 1, 'Old task', 'done', '[]', ?, ?)
      `).run(oldTs, oldTs);
    } finally {
      db.close();
    }

    const historyDb = s.openHistoryDb();
    try {
      historyDb.prepare('INSERT INTO sessions(id, agent, created_at) VALUES(?,?,?)').run('s-old', 'test', oldTs);
      historyDb.prepare('INSERT INTO sessions(id, agent, created_at) VALUES(?,?,?)').run('s-new', 'test', Date.now());
      historyDb.prepare('INSERT INTO turns(session_id, agent, role, text, ts, hash) VALUES(?,?,?,?,?,?)')
        .run('s-old', 'test', 'user', 'Old turn', oldTs, 'turn-old-hash');
      historyDb.prepare('INSERT INTO turns(session_id, agent, role, text, ts, hash) VALUES(?,?,?,?,?,?)')
        .run('s-new', 'test', 'user', 'New turn', Date.now(), 'turn-new-hash');
    } finally {
      historyDb.close();
    }

    const dry = s.json(['maintain', '--dry-run']);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.retainedMemories, 1, 'AKS-54 RED: dry-run must count old memory for retention');
    assert.equal(dry.retainedTurns, 1, 'AKS-54 RED: dry-run must count old turn for retention');

    db = s.openMemoryDb({ readOnly: true });
    try {
      assert.equal(db.prepare('SELECT status FROM memories WHERE id = ?').get(old.memory.id).status, 'active', 'AKS-54 RED: dry-run must not change old memory');
    } finally {
      db.close();
    }
    const historyDry = s.openHistoryDb({ readOnly: true });
    try {
      assert.equal(historyDry.prepare("SELECT COUNT(*) AS count FROM turns WHERE hash = 'turn-old-hash'").get().count, 1, 'AKS-54 RED: dry-run must not delete old turn');
    } finally {
      historyDry.close();
    }

    const applied = s.json(['maintain']);
    assert.equal(applied.retainedMemories, 1, 'AKS-54 RED: maintain must archive old memory by retentionDays');
    assert.equal(applied.retainedTurns, 1, 'AKS-54 RED: maintain must delete old turn by retentionDays');

    db = s.openMemoryDb({ readOnly: true });
    try {
      assert.equal(db.prepare('SELECT status FROM memories WHERE id = ?').get(old.memory.id).status, 'archived', 'AKS-54 RED: old memory must be archived');
      assert.equal(db.prepare('SELECT status FROM memories WHERE id = ?').get(recent.memory.id).status, 'active', 'AKS-54 RED: recent memory must stay active');
      const project = db.prepare("SELECT id, archived_at FROM projects WHERE id = 'p_old'").get();
      assert.ok(project, 'AKS-54 RED: retention must not delete projects');
      assert.equal(project.archived_at, null, 'AKS-54 RED: retention must not archive projects');
      const task = db.prepare("SELECT id, status FROM tasks WHERE id = 'OLD-1'").get();
      assert.ok(task, 'AKS-54 RED: retention must not delete tasks');
      assert.equal(task.status, 'done', 'AKS-54 RED: retention must not change task status');
    } finally {
      db.close();
    }

    const historyApplied = s.openHistoryDb({ readOnly: true });
    try {
      assert.equal(historyApplied.prepare("SELECT COUNT(*) AS count FROM turns WHERE hash = 'turn-old-hash'").get().count, 0, 'AKS-54 RED: old turn must be deleted');
      assert.equal(historyApplied.prepare("SELECT COUNT(*) AS count FROM turns WHERE hash = 'turn-new-hash'").get().count, 1, 'AKS-54 RED: recent turn must remain');
    } finally {
      historyApplied.close();
    }
  } finally {
    s.cleanup();
  }
});

test('without configured retentionDays and privatePatterns behavior stays compatible', () => {
  const s = sandbox();
  try {
    s.init();
    const config = JSON.parse(fs.readFileSync(s.configFile, 'utf8'));
    delete config.retentionDays;
    config.privatePatterns = [];
    fs.writeFileSync(s.configFile, `${JSON.stringify(config, null, 2)}\n`);

    const saved = s.json(['remember', 'Custom CUSTOM-99999 and token sk-1234567890abcdefghijklmnopqrstuv', '--scope', 'global', '--key', 'compat.fact']);
    assert.match(saved.memory.body, /CUSTOM-99999/, 'AKS-54 RED: without privatePatterns custom text must stay untouched');
    assert.doesNotMatch(saved.memory.body, /sk-1234567890abcdefghijklmnopqrstuv/, 'AKS-54 RED: built-in redaction must still apply');
    const oldTs = Date.now() - 60 * DAY;
    let db = s.openMemoryDb();
    try {
      db.prepare('UPDATE memories SET created_at = ?, updated_at = ? WHERE id = ?').run(oldTs, oldTs, saved.memory.id);
    } finally {
      db.close();
    }
    const historyDb = s.openHistoryDb();
    try {
      historyDb.prepare('INSERT INTO sessions(id, agent, created_at) VALUES(?,?,?)').run('s-compat', 'test', oldTs);
      historyDb.prepare('INSERT INTO turns(session_id, agent, role, text, ts, hash) VALUES(?,?,?,?,?,?)')
        .run('s-compat', 'test', 'user', 'Compat turn', oldTs, 'turn-compat-hash');
    } finally {
      historyDb.close();
    }

    const result = s.json(['maintain']);
    assert.equal(result.retainedMemories, 0, 'AKS-54 RED: retention must be off without configured retentionDays');
    assert.equal(result.retainedTurns, 0, 'AKS-54 RED: turn retention must be off without configured retentionDays');
    db = s.openMemoryDb({ readOnly: true });
    try {
      assert.equal(db.prepare('SELECT status FROM memories WHERE id = ?').get(saved.memory.id).status, 'active', 'AKS-54 RED: old memory must stay active without retentionDays');
    } finally {
      db.close();
    }
    const historyRead = s.openHistoryDb({ readOnly: true });
    try {
      assert.equal(historyRead.prepare("SELECT COUNT(*) AS count FROM turns WHERE hash = 'turn-compat-hash'").get().count, 1, 'AKS-54 RED: old turn must stay without retentionDays');
    } finally {
      historyRead.close();
    }
  } finally {
    s.cleanup();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
const repoRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const HOUR = 60 * 60 * 1000;

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-doctor-health-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'doctor-health-demo' }));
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
  const init = (extra = []) => json(['init', '--yes', '--no-import', '--no-skills', '--no-timers', ...extra]);
  const configFile = path.join(aksHome, 'config', 'config.json');
  const updateConfig = (mutate) => {
    const current = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    const next = mutate(current) ?? current;
    fs.writeFileSync(configFile, `${JSON.stringify(next, null, 2)}\n`);
  };
  const openHistory = (options = { readOnly: false }) => new DatabaseSync(path.join(aksHome, 'data', 'history.db'), options);
  const openMemory = (options = { readOnly: false }) => new DatabaseSync(path.join(aksHome, 'data', 'aks.db'), options);
  const doctor = (options) => {
    const result = run(['doctor', '--json'], options);
    let report = null;
    try { report = JSON.parse(result.stdout); } catch { /* keep null for diagnostics */ }
    return { ...result, report };
  };
  return { root, home, aksHome, project, env, run, json, init, updateConfig, openHistory, openMemory, doctor, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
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
      .run(session.projectId, session.directory, session.projectName ?? 'project');
    db.prepare('INSERT INTO session_v2(id, project_id, directory, title, model, time_created, time_updated) VALUES(?,?,?,?,?,?,?)')
      .run(session.id, session.projectId, session.directory, session.title ?? session.id, 'model', 1000, 2000);
    db.prepare('INSERT INTO session_message(id, session_id, type, seq, time_created, data) VALUES(?,?,?,?,?,?)')
      .run(`${session.id}-u`, session.id, 'user', 1, 1000, JSON.stringify({ text: session.userText ?? 'hello' }));
  }
  db.close();
}

function writeClaudeTranscript(home, project, sessionId) {
  const file = path.join(home, '.claude', 'projects', '-tmp-demo', `${sessionId}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    JSON.stringify({ type: 'user', sessionId, cwd: project, message: { content: 'Claude import health check' }, timestamp: '2026-12-20T00:00:00Z' }),
    JSON.stringify({ type: 'assistant', sessionId, cwd: project, message: { content: [{ type: 'text', text: 'Claude import healthy answer' }] }, timestamp: '2026-12-20T00:00:01Z' }),
  ].join('\n') + '\n');
}

function writeCodexRollout(home, project, sessionId) {
  const file = path.join(home, '.codex', 'sessions', '2026', '12', '22', `rollout-${sessionId}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    JSON.stringify({ timestamp: '2026-12-22T09:39:52.000Z', type: 'session_meta', payload: { session_id: sessionId, cwd: project } }),
    JSON.stringify({ timestamp: '2026-12-22T09:39:54.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Codex import health question' }] } }),
    JSON.stringify({ timestamp: '2026-12-22T09:39:57.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Codex import health answer' }] } }),
  ].join('\n') + '\n');
}

function writePiSession(home, project, sessionId) {
  const file = path.join(home, '.pi', 'agent', 'sessions', '--tmp-demo--', `2026-12-20T19-09-14-998Z_${sessionId}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    JSON.stringify({ type: 'session', version: 3, id: sessionId, timestamp: '2026-12-20T19:09:14.998Z', cwd: project }),
    JSON.stringify({ type: 'message', id: 'p2', timestamp: '2026-12-20T19:09:22.000Z', message: { role: 'user', content: [{ type: 'text', text: 'Pi import health question' }] } }),
    JSON.stringify({ type: 'message', id: 'p3', timestamp: '2026-12-20T19:09:27.377Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Pi import health answer' }] } }),
  ].join('\n') + '\n');
}

function makeClaudeMemDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE observations (id INTEGER PRIMARY KEY, memory_session_id TEXT, project TEXT, title TEXT, subtitle TEXT, facts TEXT, narrative TEXT, text TEXT, created_at_epoch INTEGER);
    CREATE TABLE session_summaries (id INTEGER PRIMARY KEY, memory_session_id TEXT, project TEXT, request TEXT, investigated TEXT, learned TEXT, completed TEXT, next_steps TEXT, notes TEXT, created_at_epoch INTEGER);
    CREATE TABLE user_prompts (id INTEGER PRIMARY KEY, session_db_id INTEGER, content_session_id TEXT, prompt_number INTEGER, prompt_text TEXT, created_at_epoch INTEGER);
  `);
  db.prepare('INSERT INTO observations(id, project, title, narrative, created_at_epoch) VALUES(?,?,?,?,?)')
    .run(1, 'doctor-health-demo', 'Claude-mem health observation', 'Imported observation', 1700000000000);
  db.close();
}

function writeMockClaude(home) {
  const dir = path.join(home, 'bin');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'claude');
  fs.writeFileSync(file, '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  fs.chmodSync(file, 0o755);
  return { dir, env: { PATH: `${dir}:${process.env.PATH ?? ''}` } };
}

test('doctor reports fresh import health for all five agents', () => {
  const s = sandbox();
  try {
    s.init();
    const opencodeDb = path.join(s.home, '.local', 'share', 'opencode', 'opencode.db');
    makeOpencodeDb(opencodeDb, [{ id: 'oc-health', projectId: 'prj-health', directory: s.project, userText: 'OpenCode health question' }]);
    writeClaudeTranscript(s.home, s.project, 'claude-health');
    writeCodexRollout(s.home, s.project, 'codex-health');
    writePiSession(s.home, s.project, 'pi-health');
    makeClaudeMemDb(path.join(s.home, '.claude-mem', 'claude-mem.db'));

    const ingest = s.run(['ingest', '--all', '--json']);
    assert.equal(ingest.status, 0, `AKS-55 RED: ingest --all failed:\n${ingest.stdout}\n${ingest.stderr}`);

    const doctor = s.doctor();
    assert.equal(doctor.status, 0, `AKS-55 RED: doctor must stay green after healthy imports:\n${doctor.stdout}\n${doctor.stderr}`);
    const report = doctor.report;
    assert.equal(report.ok, true);
    for (const agent of ['opencode', 'claude-code', 'claude-mem', 'codex', 'pi']) {
      const item = report.checks.find((c) => c.name === `ingest-${agent}`);
      assert.ok(item, `AKS-55 RED: doctor must show ingest-${agent}, checks: ${report.checks.map((c) => c.name).join(', ')}`);
      assert.equal(item.status, 'ok', `AKS-55 RED: fresh import must be ok: ${JSON.stringify(item)}`);
      assert.match(item.detail, /last success:/i, `AKS-55 RED: ingest check must show last success time: ${JSON.stringify(item)}`);
    }
  } finally {
    s.cleanup();
  }
});

test('doctor surfaces broken import as error without leaking private patterns and recovers after clean import', () => {
  const s = sandbox();
  try {
    s.init();
    s.updateConfig((config) => ({ ...config, privatePatterns: ['SECRET-[0-9]+'] }));
    const opencodeDb = path.join(s.home, '.local', 'share', 'opencode', 'opencode.db');
    makeOpencodeDb(opencodeDb, [
      { id: 'bad-doctor-session', projectId: 'prj-health', directory: s.project, userText: 'Broken session' },
      { id: 'good-doctor-session', projectId: 'prj-health', directory: s.project, userText: 'Good session' },
    ]);
    const history = s.openHistory();
    try {
      history.exec(`
        CREATE TRIGGER fail_bad_doctor_session BEFORE INSERT ON sessions
        WHEN NEW.id = 'bad-doctor-session'
        BEGIN
          SELECT RAISE(ABORT, 'AKS-55 broken SECRET-777');
        END;
      `);
    } finally {
      history.close();
    }

    const ingest = s.run(['ingest', '--all', '--json']);
    assert.equal(ingest.status, 1, `AKS-55 setup: broken source must fail:\n${ingest.stdout}\n${ingest.stderr}`);

    const doctor = s.doctor();
    assert.equal(doctor.status, 1, `AKS-55 RED: doctor must exit non-zero on import error:\n${doctor.stdout}\n${doctor.stderr}`);
    assert.ok(doctor.report, 'AKS-55 RED: doctor JSON must parse');
    assert.equal(doctor.report.ok, false, 'AKS-55 RED: import error must not be masked as ok');
    const item = doctor.report.checks.find((c) => c.name === 'ingest-opencode');
    assert.ok(item, 'AKS-55 RED: ingest-opencode check missing');
    assert.equal(item.status, 'error', `AKS-55 RED: broken import must be error: ${JSON.stringify(item)}`);
    assert.match(item.detail, /AKS-55 broken/, `AKS-55 RED: error detail must show cause: ${JSON.stringify(item)}`);
    assert.match(item.detail, /last success: never/i, `AKS-55 RED: failed import must not claim success: ${JSON.stringify(item)}`);
    assert.doesNotMatch(doctor.stdout, /SECRET-777/, 'AKS-55 RED: doctor must not leak redacted secret from error');
    assert.doesNotMatch(doctor.stdout, /SECRET-\[0-9\]\+/, 'AKS-55 RED: doctor must not print private patterns');

    const cleanup = s.openHistory();
    try { cleanup.exec('DROP TRIGGER fail_bad_doctor_session'); } finally { cleanup.close(); }
    const recovered = s.run(['ingest', '--opencode', '--json']);
    assert.equal(recovered.status, 0, `AKS-55 setup: recovery import failed:\n${recovered.stdout}\n${recovered.stderr}`);
    const after = s.doctor();
    const recoveredCheck = after.report.checks.find((c) => c.name === 'ingest-opencode');
    assert.equal(recoveredCheck.status, 'ok', `AKS-55 RED: clean import must clear last error: ${JSON.stringify(recoveredCheck)}`);
    assert.doesNotMatch(recoveredCheck.detail, /AKS-55 broken/i, 'AKS-55 RED: old error must be cleared after successful import');
  } finally {
    s.cleanup();
  }
});

test('doctor warns on stale or missing imports without masking warnings as ok', () => {
  const s = sandbox();
  try {
    s.init();
    const history = s.openHistory();
    try {
      history.prepare('INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
        .run('ingest.pi.last', String(Date.now() - 48 * HOUR));
      history.prepare('INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
        .run('ingest.opencode.last', String(Date.now()));
    } finally {
      history.close();
    }
    const doctor = s.doctor();
    assert.equal(doctor.status, 0, `AKS-55 RED: warnings must keep existing exit code semantics:\n${doctor.stdout}\n${doctor.stderr}`);
    assert.equal(doctor.report.ok, true);
    const stale = doctor.report.checks.find((c) => c.name === 'ingest-pi');
    assert.ok(stale, 'AKS-55 RED: ingest-pi check missing');
    assert.equal(stale.status, 'warn', `AKS-55 RED: stale import must be warn: ${JSON.stringify(stale)}`);
    assert.match(stale.detail, /stale/i);
    const missing = doctor.report.checks.find((c) => c.name === 'ingest-codex');
    assert.equal(missing.status, 'warn', `AKS-55 RED: missing import must be warn: ${JSON.stringify(missing)}`);
    const fresh = doctor.report.checks.find((c) => c.name === 'ingest-opencode');
    assert.equal(fresh.status, 'ok', `AKS-55 RED: fresh import must be ok: ${JSON.stringify(fresh)}`);
  } finally {
    s.cleanup();
  }
});

test('doctor reports plugin enabled state, runtime version probe and broken runtime', () => {
  const s = sandbox();
  try {
    const mock = writeMockClaude(s.home);
    const env = { ...s.env, ...mock.env };
    const init = s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'claude', '--json'], { env });
    assert.equal(init.status, 0, `AKS-55 setup: init claude failed:\n${init.stdout}\n${init.stderr}`);

    const doctor = s.doctor({ env });
    assert.equal(doctor.status, 0, `AKS-55 RED: healthy plugin doctor failed:\n${doctor.stdout}\n${doctor.stderr}`);
    const names = doctor.report.checks.map((c) => c.name);
    for (const name of ['claude-plugin', 'claude-mcp', 'claude-runtime', 'claude-archive']) {
      assert.ok(names.includes(name), `AKS-55 RED: doctor missing ${name}, got: ${names.join(', ')}`);
    }
    const runtime = doctor.report.checks.find((c) => c.name === 'claude-runtime');
    assert.equal(runtime.status, 'ok', `AKS-55 RED: installed plugin runtime probe must be ok: ${JSON.stringify(runtime)}`);
    assert.match(runtime.detail, new RegExp(pkg.version.replace(/\./g, '\\.')));
    const archive = doctor.report.checks.find((c) => c.name === 'claude-archive');
    assert.equal(archive.status, 'ok', `AKS-55 RED: repo archive readiness must be ok: ${JSON.stringify(archive)}`);

    const cache = path.join(s.home, '.claude', 'plugins', 'cache', 'aks', 'aks', pkg.version);
    fs.rmSync(path.join(cache, 'runtime', 'vendor', 'yaml', 'dist'), { recursive: true, force: true });
    const broken = s.doctor({ env });
    assert.equal(broken.status, 1, `AKS-55 RED: broken installed runtime must fail doctor:\n${broken.stdout}\n${broken.stderr}`);
    assert.equal(broken.report.ok, false, 'AKS-55 RED: broken runtime must not be masked as ok');
    const brokenRuntime = broken.report.checks.find((c) => c.name === 'claude-runtime');
    assert.equal(brokenRuntime.status, 'error', `AKS-55 RED: broken runtime probe must be error: ${JSON.stringify(brokenRuntime)}`);
    const brokenPlugin = broken.report.checks.find((c) => c.name === 'claude-plugin');
    assert.notEqual(brokenPlugin.status, 'ok', `AKS-55 RED: broken plugin must not be reported ok: ${JSON.stringify(brokenPlugin)}`);
  } finally {
    s.cleanup();
  }
});

test('doctor detects plugin archive missing vendored yaml dist via git ls-files', () => {
  const s = sandbox();
  try {
    s.init();
    const fakeBin = path.join(s.root, 'fake-bin');
    fs.mkdirSync(fakeBin, { recursive: true });
    const fakeGit = path.join(fakeBin, 'git');
    fs.writeFileSync(fakeGit, [
      '#!/usr/bin/env bash',
      'if [ "$1" = "ls-files" ]; then',
      "  printf '%s\\n' 'plugin/claude-code/runtime/bin/aks' 'plugin/claude-code/runtime/src/aks/cli.mjs' 'plugin/claude-code/runtime/vendor/yaml/package.json'",
      '  exit 0',
      'fi',
      'exit 1',
    ].join('\n') + '\n', { mode: 0o755 });
    fs.chmodSync(fakeGit, 0o755);

    const doctor = s.doctor({ env: { PATH: `${fakeBin}:${s.env.PATH ?? ''}` } });
    assert.equal(doctor.status, 1, `AKS-55 RED: incomplete git archive must fail doctor:\n${doctor.stdout}\n${doctor.stderr}`);
    assert.equal(doctor.report.ok, false, 'AKS-55 RED: archive defect must not be masked as ok');
    const archive = doctor.report.checks.find((c) => c.name === 'claude-archive');
    assert.ok(archive, 'AKS-55 RED: claude-archive check missing');
    assert.equal(archive.status, 'error', `AKS-55 RED: missing vendored yaml dist must be error: ${JSON.stringify(archive)}`);
    assert.match(archive.detail, /vendor\/yaml\/dist/);
  } finally {
    s.cleanup();
  }
});

test('doctor reports effective retention and privatePatterns status without printing patterns', () => {
  const s = sandbox();
  try {
    s.init();
    const initial = s.json(['doctor']);
    const retentionOn = initial.checks.find((c) => c.name === 'retention');
    const patternsEmpty = initial.checks.find((c) => c.name === 'private-patterns');
    assert.ok(retentionOn, 'AKS-55 RED: retention check missing');
    assert.equal(retentionOn.status, 'ok');
    assert.match(retentionOn.detail, /180/);
    assert.ok(patternsEmpty, 'AKS-55 RED: private-patterns check missing');
    assert.equal(patternsEmpty.status, 'ok');
    assert.match(patternsEmpty.detail, /0|none|empty/i);

    s.updateConfig((config) => ({ ...config, retentionDays: 30, privatePatterns: ['SECRET-[0-9]+', '/PRIVATE_[A-Z]+/'] }));
    const configured = s.run(['doctor', '--json']);
    assert.equal(configured.status, 0, `AKS-55 RED: configured policies doctor failed:\n${configured.stdout}\n${configured.stderr}`);
    const report = JSON.parse(configured.stdout);
    const retention = report.checks.find((c) => c.name === 'retention');
    assert.equal(retention.status, 'ok');
    assert.match(retention.detail, /30/);
    const patterns = report.checks.find((c) => c.name === 'private-patterns');
    assert.equal(patterns.status, 'ok');
    assert.match(patterns.detail, /2/);
    assert.doesNotMatch(configured.stdout, /SECRET-\[0-9\]\+/, 'AKS-55 RED: doctor must not print private pattern source');
    assert.doesNotMatch(configured.stdout, /PRIVATE_\[A-Z\]\+/, 'AKS-55 RED: doctor must not print private pattern source');

    s.updateConfig((config) => {
      const next = { ...config, privatePatterns: [] };
      delete next.retentionDays;
      return next;
    });
    const disabled = s.json(['doctor']);
    const retentionOff = disabled.checks.find((c) => c.name === 'retention');
    assert.equal(retentionOff.status, 'ok', `AKS-55 RED: disabled retention must be a valid status: ${JSON.stringify(retentionOff)}`);
    assert.match(retentionOff.detail, /disabled/i);
    const patternsOff = disabled.checks.find((c) => c.name === 'private-patterns');
    assert.equal(patternsOff.status, 'ok');
    assert.match(patternsOff.detail, /0|none|empty/i);
  } finally {
    s.cleanup();
  }
});

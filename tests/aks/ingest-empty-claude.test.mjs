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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-ingest-empty-claude-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'ingest-empty-claude-demo' }));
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
  const openHistory = (options = { readOnly: true }) => new DatabaseSync(path.join(aksHome, 'data', 'history.db'), options);
  return { root, home, aksHome, project, run, json, init, openHistory, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function metadataRows(sessionId, cwd) {
  const timestamp = '2026-12-24T19:26:00.000Z';
  return [
    { type: 'last-prompt', sessionId, cwd, timestamp, leafUuid: 'leaf-1' },
    { type: 'mode', sessionId, cwd, timestamp, mode: 'normal' },
    { type: 'permission-mode', sessionId, cwd, timestamp, permissionMode: 'acceptEdits', mode: 'normal' },
    { type: 'attachment', sessionId, cwd, timestamp, attachment: { type: 'hook_success', hookName: 'SessionStart' } },
    { type: 'attachment', sessionId, cwd, timestamp, attachment: { type: 'hook_additional_context', content: 'SessionStart context' } },
    { type: 'system', sessionId, cwd, timestamp, isMeta: true, message: { content: 'Metadata-only system record' } },
    { type: 'system', sessionId, cwd, timestamp, message: { isMeta: true, content: 'Nested metadata-only system record' } },
    { type: 'cost-state', sessionId, cwd, timestamp, cost: { totalCostUsd: 0 } },
  ];
}

function writeClaudeFile(home, sessionId, rows) {
  const file = path.join(home, '.claude', 'projects', '-tmp-demo', `${sessionId}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  return file;
}

test('metadata-only Claude Code transcript imports as empty without source error and doctor stays ok', () => {
  const s = sandbox();
  try {
    s.init();
    const sessionId = '5fe91e3c-meta-only';
    const file = path.join(s.root, `${sessionId}.jsonl`);
    fs.writeFileSync(file, metadataRows(sessionId, s.project).map((row) => JSON.stringify(row)).join('\n') + '\n');

    const ingested = s.run(['ingest', '--claude-code', '--file', file, '--json']);
    assert.equal(ingested.status, 0, `AKS-64 RED: metadata-only Claude Code transcript must not fail ingest:\nstdout=${ingested.stdout}\nstderr=${ingested.stderr}`);
    const result = JSON.parse(ingested.stdout);
    assert.equal(result.claudeCode.errors, undefined, `AKS-64 RED: metadata-only transcript must not report source errors: ${JSON.stringify(result.claudeCode)}`);
    assert.equal(result.claudeCode.turns, 0);
    assert.equal(result.claudeCode.sessions, 0);

    const history = s.openHistory();
    let last;
    let error;
    try {
      last = history.prepare("SELECT v FROM meta WHERE k = 'ingest.claude-code.last'").get()?.v;
      error = history.prepare("SELECT v FROM meta WHERE k = 'ingest.claude-code.error'").get()?.v;
    } finally {
      history.close();
    }
    assert.ok(last, 'AKS-64 RED: successful empty import must update ingest.claude-code.last');
    assert.equal(error, undefined, `AKS-64 RED: successful empty import must clear ingest.claude-code.error: ${error}`);

    const doctor = s.run(['doctor', '--json']);
    assert.equal(doctor.status, 0, `AKS-64 RED: doctor must not fail because of metadata-only transcript:\nstdout=${doctor.stdout}\nstderr=${doctor.stderr}`);
    const report = JSON.parse(doctor.stdout);
    const check = report.checks.find((item) => item.name === 'ingest-claude-code');
    assert.equal(check?.status, 'ok', `AKS-64 RED: doctor ingest-claude-code must be ok: ${JSON.stringify(check)}`);
  } finally {
    s.cleanup();
  }
});

test('ingest --all auto-discovers metadata-only Claude Code transcript without exit 1', () => {
  const s = sandbox();
  try {
    s.init();
    const sessionId = '5fe91e3c-auto-meta-only';
    writeClaudeFile(s.home, sessionId, metadataRows(sessionId, s.project));

    const ingested = s.run(['ingest', '--all', '--json']);
    assert.equal(ingested.status, 0, `AKS-64 RED: ingest --all must succeed with metadata-only Claude transcript:\nstdout=${ingested.stdout}\nstderr=${ingested.stderr}`);
    const result = JSON.parse(ingested.stdout);
    assert.equal(result.claudeCode.errors, undefined, `AKS-64 RED: auto-discovered metadata-only transcript must not be an error: ${JSON.stringify(result.claudeCode)}`);
    assert.equal(result.claudeCode.turns, 0);
  } finally {
    s.cleanup();
  }
});

test('mixed Claude Code transcript with metadata records still imports real turns', () => {
  const s = sandbox();
  try {
    s.init();
    const sessionId = 'mixed-claude-session';
    const file = writeClaudeFile(s.home, sessionId, [
      ...metadataRows(sessionId, s.project),
      { type: 'user', sessionId, cwd: s.project, timestamp: '2026-12-24T19:26:01.000Z', message: { content: 'Mixed transcript human question' } },
      { type: 'assistant', sessionId, cwd: s.project, timestamp: '2026-12-24T19:26:02.000Z', message: { content: [{ type: 'text', text: 'Mixed transcript assistant answer' }] } },
    ]);

    const ingested = s.run(['ingest', '--claude-code', '--file', file, '--json']);
    assert.equal(ingested.status, 0, `mixed Claude transcript must remain importable:\nstdout=${ingested.stdout}\nstderr=${ingested.stderr}`);
    const result = JSON.parse(ingested.stdout);
    assert.equal(result.claudeCode.errors, undefined);
    assert.equal(result.claudeCode.turns, 2);

    const history = s.openHistory();
    try {
      const turns = history.prepare("SELECT role, text FROM turns WHERE agent = 'claude-code' ORDER BY ts, id").all();
      assert.deepEqual(turns.map((row) => row.role), ['user', 'assistant']);
      assert.match(turns[0].text, /Mixed transcript human question/);
      assert.match(turns[1].text, /Mixed transcript assistant answer/);
    } finally {
      history.close();
    }
  } finally {
    s.cleanup();
  }
});

test('unknown format with substantive records still reports explicit unsupported error', () => {
  const s = sandbox();
  try {
    s.init();
    const file = path.join(s.root, 'unknown-format.jsonl');
    fs.writeFileSync(file, `${JSON.stringify({
      type: 'not-a-claude-record',
      sessionId: 'unknown-substantive',
      timestamp: '2026-12-24T19:26:00.000Z',
      message: { content: 'Substantive unknown format payload' },
    })}\n`);

    const ingested = s.run(['ingest', '--claude-code', '--file', file, '--json']);
    assert.equal(ingested.status, 1, `unknown substantive transcript must fail explicitly:\nstdout=${ingested.stdout}\nstderr=${ingested.stderr}`);
    const result = JSON.parse(ingested.stdout);
    assert.ok(Array.isArray(result.claudeCode.errors) && result.claudeCode.errors.length >= 1, `unknown substantive format must report an error: ${JSON.stringify(result.claudeCode)}`);
    assert.match(result.claudeCode.errors[0].error, /unsupported claude-code transcript format/i);
  } finally {
    s.cleanup();
  }
});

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

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-claude-plugin-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, '.config/opencode'), { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome, PATH: process.env.PATH ?? '' };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  const run = (args, { cwd = project, input, env: extraEnv } = {}) =>
    spawnSync(process.execPath, [bin, ...args], {
      cwd,
      env: { ...env, ...extraEnv },
      encoding: 'utf8',
      input,
    });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed:\nstatus=${result.status}\nstdout=${result.stdout}\nstderr=${result.stderr}`);
    return JSON.parse(result.stdout);
  };
  return {
    root, home, aksHome, project, env, run, json,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function readJson(file) {
  assert.ok(fs.existsSync(file), `expected JSON file to exist: ${file}`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function installMockClaude(home) {
  const dir = path.join(home, 'bin');
  const log = path.join(home, 'claude-calls.log');
  fs.mkdirSync(dir, { recursive: true });
  const script = `#!/usr/bin/env bash
set -eu
printf '%s\n' "$*" >> ${JSON.stringify(log)}
exit 0
`;
  const file = path.join(dir, 'claude');
  fs.writeFileSync(file, script, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
  return { dir, log, file };
}

function readClaudeCalls(log) {
  if (!fs.existsSync(log)) return [];
  return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
}

function withMockClaudeOnPath(s) {
  const mock = installMockClaude(s.home);
  return { ...mock, env: { ...s.env, PATH: `${mock.dir}:${s.env.PATH}` } };
}

function makeClaudeMemDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE observations (id INTEGER PRIMARY KEY, project TEXT, title TEXT, subtitle TEXT, facts TEXT, narrative TEXT, text TEXT, created_at_epoch INTEGER);
    CREATE TABLE session_summaries (id INTEGER PRIMARY KEY, project TEXT, request TEXT, investigated TEXT, learned TEXT, completed TEXT, next_steps TEXT, notes TEXT, created_at_epoch INTEGER);
  `);
  db.prepare('INSERT INTO observations(project, title, facts, narrative, created_at_epoch) VALUES(?,?,?,?,?)')
    .run('demo', 'Nginx setup', 'We use a unix socket', 'Checked config', 1700000000000);
  db.prepare('INSERT INTO session_summaries(project, request, learned, created_at_epoch) VALUES(?,?,?,?)')
    .run('demo', 'Configure proxy', 'Proxy works', 1700000001000);
  db.close();
}

test('repo ships Claude Code plugin manifest, MCP, hooks, skill and launcher', () => {
  const marketplace = readJson(path.join(repoRoot, '.claude-plugin/marketplace.json'));
  assert.equal(marketplace.name, 'aks');
  assert.ok(Array.isArray(marketplace.plugins) && marketplace.plugins.length >= 1, 'marketplace must list aks plugin');
  const entry = marketplace.plugins.find((p) => p.name === 'aks');
  assert.ok(entry, 'marketplace must contain aks plugin entry');
  assert.equal(entry.version, pkg.version);
  assert.equal(entry.source, './plugin/claude-code');

  const plugin = readJson(path.join(repoRoot, 'plugin/claude-code/.claude-plugin/plugin.json'));
  assert.equal(plugin.name, 'aks');
  assert.equal(plugin.version, pkg.version);
  assert.equal(plugin.icon, './.claude-plugin/icon.png');
  const iconFile = path.join(repoRoot, 'plugin/claude-code/.claude-plugin/icon.png');
  assert.ok(fs.existsSync(iconFile), 'plugin must ship a raster icon for Claude Code');
  const iconBytes = fs.readFileSync(iconFile);
  assert.equal(iconBytes.subarray(1, 4).toString('ascii'), 'PNG');
  assert.equal(iconBytes.readUInt32BE(16), 1024);
  assert.equal(iconBytes.readUInt32BE(20), 1024);

  const mcp = readJson(path.join(repoRoot, 'plugin/claude-code/.mcp.json'));
  assert.ok(mcp.mcpServers?.aks, 'mcpServers.aks must exist');
  assert.equal(mcp.mcpServers.aks.type, 'stdio');
  assert.equal(mcp.mcpServers.aks.command, 'node');
  assert.deepEqual(mcp.mcpServers.aks.args, ['${CLAUDE_PLUGIN_ROOT}/scripts/aks-launcher.mjs', 'mcp']);

  const hooks = readJson(path.join(repoRoot, 'plugin/claude-code/hooks/hooks.json'));
  for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd']) {
    assert.ok(hooks.hooks?.[event]?.length, `hooks must define ${event}`);
    const command = JSON.stringify(hooks.hooks[event]);
    assert.match(command, /aks-hook\.mjs/, `${event} must call aks-hook.mjs`);
  }

  const skill = fs.readFileSync(path.join(repoRoot, 'plugin/claude-code/skills/aks/SKILL.md'), 'utf8');
  assert.match(skill, /name:\s*aks/i);
  assert.match(skill, /AKS|memory|task/i);

  const readme = fs.readFileSync(path.join(repoRoot, 'plugin/claude-code/README.md'), 'utf8');
  assert.match(readme, /Claude Code/i);
  assert.match(readme, /aks/);

  for (const file of ['plugin/claude-code/scripts/aks-launcher.mjs', 'plugin/claude-code/scripts/aks-hook.mjs']) {
    assert.ok(fs.existsSync(path.join(repoRoot, file)), `${file} must exist`);
  }

  assert.ok(pkg.files.includes('.claude-plugin'), 'package.json files must include .claude-plugin');
  assert.ok(pkg.files.includes('plugin'), 'package.json files must include plugin');
});

test('repo ships Codex manifest, shared icon, marketplace and self-contained runtime', () => {
  const codex = readJson(path.join(repoRoot, 'plugin/claude-code/.codex-plugin/plugin.json'));
  assert.equal(codex.name, 'aks');
  assert.equal(codex.version, pkg.version);
  assert.equal(codex.interface?.displayName, 'AKS');
  assert.equal(codex.interface?.logo, './assets/logo.png');
  assert.equal(codex.interface?.composerIcon, './assets/composer-icon.png');
  assert.ok(codex.skills);
  assert.ok(codex.mcpServers);

  for (const rel of ['plugin/claude-code/assets/logo.png', 'plugin/claude-code/assets/composer-icon.png', 'plugin/claude-code/runtime/bin/aks', 'plugin/claude-code/runtime/src/aks/cli.mjs']) {
    assert.ok(fs.existsSync(path.join(repoRoot, rel)), `${rel} must exist`);
  }
  const logoBytes = fs.readFileSync(path.join(repoRoot, 'plugin/claude-code/assets/logo.png'));
  assert.equal(logoBytes.readUInt32BE(16), 1024);
  assert.equal(logoBytes.readUInt32BE(20), 1024);
  for (const rel of [
    'plugin/claude-code/assets/composer-icon.png',
    'plugin/claude-code/.claude-plugin/icon.png',
    'docs/assets/aks-icon.png',
  ]) {
    assert.ok(fs.readFileSync(path.join(repoRoot, rel)).equals(logoBytes), `${rel} must match the canonical AKS icon`);
  }

  const marketplace = readJson(path.join(repoRoot, '.agents/plugins/marketplace.json'));
  assert.equal(marketplace.name, 'aks');
  const entry = marketplace.plugins?.find((p) => p.name === 'aks');
  assert.ok(entry, 'Codex marketplace must list aks');
  assert.equal(entry.source?.path, './plugin/claude-code');

  const runtimeVersion = spawnSync(process.execPath, [path.join(repoRoot, 'plugin/claude-code/runtime/bin/aks'), 'version'], {
    cwd: repoRoot,
    env: { ...process.env, AKS_HOME: path.join(os.tmpdir(), `aks-runtime-${process.pid}`) },
    encoding: 'utf8',
  });
  assert.equal(runtimeVersion.status, 0, runtimeVersion.stderr + runtimeVersion.stdout);
  assert.equal(JSON.parse(runtimeVersion.stdout).version, pkg.version);
});

test('aks hook claude session-start returns bootstrap context and tolerates broken input', () => {
  const s = sandbox();
  try {
    const result = s.run(['hook', 'claude', 'session-start'], { input: '{"session_id":"sess-1","cwd":"/tmp/demo"}' });
    assert.equal(result.status, 0, `hook session-start failed:\nstdout=${result.stdout}\nstderr=${result.stderr}`);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.hookSpecificOutput?.hookEventName, 'SessionStart');
    const context = payload.hookSpecificOutput?.additionalContext ?? '';
    assert.match(context, /AKS|memory|recall|task/i);
    const approxTokens = Math.ceil(context.length / 4);
    assert.ok(approxTokens <= 500, `additionalContext must fit bootstrap budget, got ~${approxTokens} tokens`);

    const broken = s.run(['hook', 'claude', 'session-start'], { input: '{not-json' });
    assert.equal(broken.status, 0, `broken stdin must not fail hook:\nstdout=${broken.stdout}\nstderr=${broken.stderr}`);
    // Should still emit valid JSON or empty output, but never crash the session.
    const out = broken.stdout.trim();
    if (out) {
      assert.doesNotThrow(() => JSON.parse(out), 'broken-stdin hook output must be valid JSON when present');
    }
  } finally {
    s.cleanup();
  }
});

test('aks hook claude imports transcript idempotently and redacts secrets', () => {
  const s = sandbox();
  try {
    // Register the project so transcript cwd can bind to a real AKS project.
    const init = s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'claude']);
    assert.equal(init.status, 0, init.stderr + init.stdout);
    const proj = s.run(['project', 'init', '--code', 'DEM'], { cwd: s.project });
    assert.equal(proj.status, 0, proj.stderr + proj.stdout);

    const transcript = path.join(s.root, 'transcript.jsonl');
    const lines = [
      JSON.stringify({ type: 'user', sessionId: 'claude-sess-1', cwd: s.project, message: { content: 'Please remember sk-1234567890abcdefghijklmnopqrstuv' }, timestamp: '2026-01-01T00:00:00Z' }),
      JSON.stringify({ type: 'assistant', sessionId: 'claude-sess-1', cwd: s.project, message: { content: [{ type: 'text', text: 'I will store it safely.' }] }, timestamp: '2026-01-01T00:00:01Z' }),
      JSON.stringify({ type: 'tool_use', sessionId: 'claude-sess-1', cwd: s.project, tool: 'shell', input: { command: 'echo hi' }, timestamp: '2026-01-01T00:00:02Z' }),
      JSON.stringify({ type: 'tool_result', sessionId: 'claude-sess-1', cwd: s.project, tool: 'shell', output: 'hi', timestamp: '2026-01-01T00:00:03Z' }),
    ];
    fs.writeFileSync(transcript, `${lines.join('\n')}\n`);

    const payload = JSON.stringify({ session_id: 'claude-sess-1', transcript_path: transcript, cwd: s.project, hook_event_name: 'Stop' });
    const first = s.run(['hook', 'claude', 'stop'], { input: payload });
    assert.equal(first.status, 0, `hook stop failed:\nstdout=${first.stdout}\nstderr=${first.stderr}`);

    const second = s.run(['hook', 'claude', 'stop'], { input: payload });
    assert.equal(second.status, 0, `second hook stop failed:\nstdout=${second.stdout}\nstderr=${second.stderr}`);

    const db = new DatabaseSync(path.join(s.aksHome, 'data', 'history.db'));
    try {
      const sessions = db.prepare("SELECT * FROM sessions WHERE agent = 'claude-code'").all();
      assert.equal(sessions.length, 1, 'repeated import must not duplicate sessions');
      assert.equal(sessions[0].cwd, fs.realpathSync(s.project));
      assert.ok(sessions[0].project_id, 'session should bind to registered project');

      const turns = db.prepare("SELECT * FROM turns WHERE agent = 'claude-code' ORDER BY ts, id").all();
      assert.ok(turns.length >= 2, 'user/assistant turns must be imported');
      const roles = new Set(turns.map((t) => t.role));
      assert.ok(roles.has('user'));
      assert.ok(roles.has('assistant'));
      const texts = turns.map((t) => t.text).join('\n');
      assert.doesNotMatch(texts, /sk-1234567890abcdefghijklmnopqrstuv/, 'secret must be redacted');
      assert.match(texts, /REDACTED/, 'redaction marker must be present');

      // A new line appended to transcript should be imported once.
      fs.appendFileSync(transcript, `${JSON.stringify({ type: 'assistant', sessionId: 'claude-sess-1', cwd: s.project, message: { content: [{ type: 'text', text: 'New line after stop.' }] }, timestamp: '2026-01-01T00:00:04Z' })}\n`);
      const third = s.run(['hook', 'claude', 'session-end'], { input: JSON.stringify({ session_id: 'claude-sess-1', transcript_path: transcript, cwd: s.project, hook_event_name: 'SessionEnd' }) });
      assert.equal(third.status, 0, third.stderr + third.stdout);
      const turnsAfter = db.prepare("SELECT * FROM turns WHERE agent = 'claude-code' ORDER BY ts, id").all();
      assert.equal(turnsAfter.length, turns.length + 1, 'only the new transcript line should be added');

      const fourth = s.run(['hook', 'claude', 'session-end'], { input: JSON.stringify({ session_id: 'claude-sess-1', transcript_path: transcript, cwd: s.project, hook_event_name: 'SessionEnd' }) });
      assert.equal(fourth.status, 0, fourth.stderr + fourth.stdout);
      const turnsFinal = db.prepare("SELECT COUNT(*) AS count FROM turns WHERE agent = 'claude-code'").get().count;
      assert.equal(turnsFinal, turnsAfter.length, 'idempotent after appended import');
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('aks ingest --claude-code imports transcript and is idempotent with hook stop', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'claude']);
    s.run(['project', 'init', '--code', 'DEM'], { cwd: s.project });

    const transcript = path.join(s.root, 'transcript.jsonl');
    fs.writeFileSync(transcript, [
      JSON.stringify({ type: 'user', sessionId: 'sess-ingest', cwd: s.project, message: { content: 'Hello from Claude Code' }, timestamp: '2026-02-01T00:00:00Z' }),
      JSON.stringify({ type: 'assistant', sessionId: 'sess-ingest', cwd: s.project, message: { content: [{ type: 'text', text: 'Hi!' }] }, timestamp: '2026-02-01T00:00:01Z' }),
    ].join('\n') + '\n');

    const ingested = s.run(['ingest', '--claude-code', '--file', transcript]);
    assert.equal(ingested.status, 0, `ingest --claude-code failed:\nstdout=${ingested.stdout}\nstderr=${ingested.stderr}`);

    const hook = s.run(['hook', 'claude', 'stop'], {
      input: JSON.stringify({ session_id: 'sess-ingest', transcript_path: transcript, cwd: s.project }),
    });
    assert.equal(hook.status, 0, hook.stderr + hook.stdout);

    const db = new DatabaseSync(path.join(s.aksHome, 'data', 'history.db'));
    try {
      const turns = db.prepare("SELECT role, text FROM turns WHERE agent = 'claude-code' ORDER BY ts, id").all();
      assert.equal(turns.length, 2, 'ingest + hook stop must produce no duplicates');
      assert.deepEqual(turns.map((t) => t.role), ['user', 'assistant']);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('aks ingest parses Codex rollout JSONL transcripts', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const transcript = path.join(s.root, 'codex-rollout.jsonl');
    fs.writeFileSync(transcript, [
      JSON.stringify({ timestamp: '2026-12-22T09:39:52.000Z', type: 'session_meta', payload: { session_id: 'codex-sess-1', cwd: s.project } }),
      JSON.stringify({ timestamp: '2026-12-22T09:39:53.000Z', type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'ignore developer' }] } }),
      JSON.stringify({ timestamp: '2026-12-22T09:39:54.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'What did we decide about exports?' }] } }),
      JSON.stringify({ timestamp: '2026-12-22T09:39:55.000Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"cmd":"ls"}' } }),
      JSON.stringify({ timestamp: '2026-12-22T09:39:56.000Z', type: 'response_item', payload: { type: 'function_call_output', output: 'ok' } }),
      JSON.stringify({ timestamp: '2026-12-22T09:39:57.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'We decided to keep CSV exports.' }] } }),
    ].join('\n') + '\n');
    const ingested = s.run(['ingest', '--claude-code', '--file', transcript]);
    assert.equal(ingested.status, 0, ingested.stderr + ingested.stdout);
    const db = new DatabaseSync(path.join(s.aksHome, 'data', 'history.db'));
    try {
      const rows = db.prepare("SELECT role, text FROM turns WHERE agent = 'claude-code' ORDER BY ts, id").all();
      assert.equal(rows.filter((r) => r.role === 'user').length, 1);
      assert.equal(rows.filter((r) => r.role === 'assistant').length, 1);
      assert.equal(rows.filter((r) => r.role === 'tool').length, 2);
      assert.match(rows.find((r) => r.role === 'user').text, /decide about exports/);
      assert.match(rows.find((r) => r.role === 'assistant').text, /CSV exports/);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('aks init claude uses claude CLI when available and is idempotent', () => {
  const s = sandbox();
  try {
    const mock = withMockClaudeOnPath(s);
    const first = s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'claude'], { env: mock.env });
    assert.equal(first.status, 0, `init failed:\nstdout=${first.stdout}\nstderr=${first.stderr}`);

    const calls = readClaudeCalls(mock.log);
    assert.ok(calls.some((line) => /plugin\s+marketplace\s+add\s+/.test(line) && line.includes(repoRoot)), `expected marketplace add call, got:\n${calls.join('\n')}`);
    assert.ok(calls.some((line) => /plugin\s+install\s+aks@aks/.test(line)), `expected plugin install call, got:\n${calls.join('\n')}`);

    const settings = readJson(path.join(s.home, '.claude', 'settings.json'));
    assert.equal(settings.enabledPlugins?.['aks@aks'], true, 'aks plugin must be enabled after CLI install');

    // Managed block should not remain when plugin is active.
    const claudeMd = fs.existsSync(path.join(s.home, '.claude', 'CLAUDE.md'))
      ? fs.readFileSync(path.join(s.home, '.claude', 'CLAUDE.md'), 'utf8')
      : '';
    assert.doesNotMatch(claudeMd, /aks:managed:start/, 'managed block must not be present when plugin is active');

    const beforeSettings = fs.readFileSync(path.join(s.home, '.claude', 'settings.json'), 'utf8');
    const second = s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'claude'], { env: mock.env });
    assert.equal(second.status, 0, second.stderr + second.stdout);
    const callsAfter = readClaudeCalls(mock.log);
    // Idempotent: no duplicate install calls (allow same count or no-op). At minimum should not grow unbounded.
    const installCalls = callsAfter.filter((line) => /plugin\s+install\s+aks@aks/.test(line));
    assert.equal(installCalls.length, 1, `idempotent init must not reinstall plugin repeatedly:\n${callsAfter.join('\n')}`);
    assert.equal(fs.readFileSync(path.join(s.home, '.claude', 'settings.json'), 'utf8'), beforeSettings, 'idempotent init should not rewrite settings');
  } finally {
    s.cleanup();
  }
});

test('aks init repairs malformed Claude registry without dropping other plugins', () => {
  const s = sandbox();
  try {
    const mock = withMockClaudeOnPath(s);
    const pluginsDir = path.join(s.home, '.claude', 'plugins');
    writeJson(path.join(pluginsDir, 'known_marketplaces.json'), {
      thedotmack: {
        source: { source: 'github', repo: 'thedotmack/claude-mem' },
        installLocation: path.join(pluginsDir, 'marketplaces', 'thedotmack'),
        lastUpdated: '2026-12-20T12:30:45.869Z',
        autoUpdate: false,
      },
      aks: { installLocation: repoRoot },
    });
    writeJson(path.join(pluginsDir, 'installed_plugins.json'), {
      version: 2,
      plugins: {
        'claude-mem@thedotmack': [{
          scope: 'user',
          installPath: path.join(pluginsDir, 'cache', 'thedotmack', 'claude-mem', '17.16.1'),
          version: '17.16.1',
        }],
        'other@other': [{ scope: 'user', installPath: '/tmp/other', version: '1.0.0' }],
        'aks@aks': [{ scope: 'user', installPath: path.join(repoRoot, 'plugin', 'claude-code'), version: pkg.version }],
      },
    });
    writeJson(path.join(s.home, '.claude', 'settings.json'), {
      enabledPlugins: { 'claude-mem@thedotmack': true, 'other@other': true, 'aks@aks': true },
    });

    const result = s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'claude'], { env: mock.env });
    assert.equal(result.status, 0, `init failed:\n${result.stdout}\n${result.stderr}`);
    assert.deepEqual(readClaudeCalls(mock.log), [], 'CLI must not rewrite a malformed registry');

    const marketplaces = readJson(path.join(pluginsDir, 'known_marketplaces.json'));
    assert.equal(marketplaces.thedotmack?.source?.repo, 'thedotmack/claude-mem', 'other marketplaces must be preserved');
    assert.deepEqual(marketplaces.aks.source, { source: 'directory', path: repoRoot });
    assert.equal(typeof marketplaces.aks.lastUpdated, 'string');

    const installed = readJson(path.join(pluginsDir, 'installed_plugins.json'));
    assert.ok(installed.plugins['claude-mem@thedotmack'], 'claude-mem install record must be preserved');
    assert.ok(installed.plugins['other@other'], 'other plugin install record must be preserved');
    const record = installed.plugins['aks@aks'][0];
    assert.equal(record.installPath, path.join(pluginsDir, 'cache', 'aks', 'aks', pkg.version));

    const settings = readJson(path.join(s.home, '.claude', 'settings.json'));
    assert.equal(settings.enabledPlugins['claude-mem@thedotmack'], true);
    assert.equal(settings.enabledPlugins['other@other'], true);
    assert.equal(settings.enabledPlugins['aks@aks'], true);
  } finally {
    s.cleanup();
  }
});

test('aks init claude falls back to file install when claude CLI is missing', () => {
  const s = sandbox();
  try {
    const result = s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'claude'], {
      env: { ...s.env, PATH: '/usr/bin:/bin' },
    });
    assert.equal(result.status, 0, `init failed:\nstdout=${result.stdout}\nstderr=${result.stderr}`);

    const marketplaces = readJson(path.join(s.home, '.claude', 'plugins', 'known_marketplaces.json'));
    assert.ok(marketplaces.aks, 'known_marketplaces.json must contain aks');
    assert.equal(marketplaces.aks.installLocation, repoRoot);
    assert.deepEqual(marketplaces.aks.source, { source: 'directory', path: repoRoot });
    assert.equal(typeof marketplaces.aks.lastUpdated, 'string');

    const installed = readJson(path.join(s.home, '.claude', 'plugins', 'installed_plugins.json'));
    assert.equal(installed.version, 2);
    const record = installed.plugins?.['aks@aks']?.[0];
    assert.ok(record, 'installed_plugins.json must contain aks@aks');
    assert.equal(record.scope, 'user');
    const expectedInstallPath = path.join(s.home, '.claude', 'plugins', 'cache', 'aks', 'aks', pkg.version);
    assert.equal(record.installPath, expectedInstallPath);
    assert.equal(record.version, pkg.version);
    assert.ok(fs.existsSync(path.join(expectedInstallPath, '.claude-plugin', 'plugin.json')), 'plugin must be copied into Claude plugin cache');
    assert.ok(fs.existsSync(path.join(expectedInstallPath, '.mcp.json')), 'cached plugin must contain .mcp.json');

    const settings = readJson(path.join(s.home, '.claude', 'settings.json'));
    assert.equal(settings.enabledPlugins?.['aks@aks'], true);
    assert.deepEqual(settings.extraKnownMarketplaces?.aks?.source, { source: 'directory', path: repoRoot });

    const claudeMd = fs.existsSync(path.join(s.home, '.claude', 'CLAUDE.md'))
      ? fs.readFileSync(path.join(s.home, '.claude', 'CLAUDE.md'), 'utf8')
      : '';
    assert.doesNotMatch(claudeMd, /aks:managed:start/, 'managed block must not be added when plugin is active');

    // Idempotent repeat without CLI.
    const beforeM = fs.readFileSync(path.join(s.home, '.claude', 'plugins', 'known_marketplaces.json'), 'utf8');
    const beforeI = fs.readFileSync(path.join(s.home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8');
    const beforeS = fs.readFileSync(path.join(s.home, '.claude', 'settings.json'), 'utf8');
    const second = s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'claude'], {
      env: { ...s.env, PATH: '/usr/bin:/bin' },
    });
    assert.equal(second.status, 0, second.stderr + second.stdout);
    assert.equal(fs.readFileSync(path.join(s.home, '.claude', 'plugins', 'known_marketplaces.json'), 'utf8'), beforeM);
    assert.equal(fs.readFileSync(path.join(s.home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8'), beforeI);
    assert.equal(fs.readFileSync(path.join(s.home, '.claude', 'settings.json'), 'utf8'), beforeS);
  } finally {
    s.cleanup();
  }
});

test('aks init claude dry-run and --no-mcp do not install plugin', () => {
  const s = sandbox();
  try {
    const mock = withMockClaudeOnPath(s);
    const dry = s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'claude', '--dry-run'], { env: mock.env });
    assert.equal(dry.status, 0, dry.stderr + dry.stdout);
    assert.equal(fs.existsSync(path.join(s.home, '.claude', 'plugins', 'known_marketplaces.json')), false, 'dry-run must not write marketplace file');
    assert.equal(fs.existsSync(path.join(s.home, '.claude', 'plugins', 'installed_plugins.json')), false, 'dry-run must not write installed_plugins file');
    assert.deepEqual(readClaudeCalls(mock.log), [], 'dry-run must not call claude CLI');

    const noMcp = s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'claude', '--no-mcp'], {
      env: { ...s.env, PATH: '/usr/bin:/bin' },
    });
    assert.equal(noMcp.status, 0, noMcp.stderr + noMcp.stdout);
    const settingsFile = path.join(s.home, '.claude', 'settings.json');
    if (fs.existsSync(settingsFile)) {
      const settings = readJson(settingsFile);
      assert.notEqual(settings.enabledPlugins?.['aks@aks'], true, '--no-mcp must not enable aks plugin');
    }
    assert.equal(fs.existsSync(path.join(s.home, '.claude', 'plugins', 'known_marketplaces.json')), false, '--no-mcp must not register marketplace');
  } finally {
    s.cleanup();
  }
});

test('init disables Claude claude-mem plugin after import but respects --keep-claude-mem', () => {
  const s = sandbox();
  try {
    makeClaudeMemDb(path.join(s.home, '.claude-mem', 'claude-mem.db'));
    writeJson(path.join(s.home, '.claude', 'settings.json'), {
      enabledPlugins: {
        'claude-mem@thedotmack': true,
        'other@market': true,
      },
    });

    const keep = s.run(['init', '--yes', '--no-skills', '--no-timers', '--agents', 'claude', '--keep-claude-mem', '--no-mcp'], {
      env: { ...s.env, PATH: '/usr/bin:/bin' },
    });
    assert.equal(keep.status, 0, keep.stderr + keep.stdout);
    const kept = readJson(path.join(s.home, '.claude', 'settings.json'));
    assert.equal(kept.enabledPlugins['claude-mem@thedotmack'], true, '--keep-claude-mem must preserve claude-mem');
    assert.equal(kept.enabledPlugins['other@market'], true);
    assert.ok(fs.existsSync(path.join(s.home, '.claude-mem', 'claude-mem.db')), 'claude-mem data must not be removed');

    // Now run without keep; import already happened (state stored), so runtime should be disabled.
    const disable = s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'claude', '--no-mcp'], {
      env: { ...s.env, PATH: '/usr/bin:/bin' },
    });
    assert.equal(disable.status, 0, disable.stderr + disable.stdout);
    const disabled = readJson(path.join(s.home, '.claude', 'settings.json'));
    assert.equal(disabled.enabledPlugins['claude-mem@thedotmack'], false, 'claude-mem plugin must be disabled in Claude settings');
    assert.equal(disabled.enabledPlugins['other@market'], true, 'other plugins must stay enabled');
    assert.ok(fs.existsSync(path.join(s.home, '.claude-mem', 'claude-mem.db')), 'claude-mem data must remain');
  } finally {
    s.cleanup();
  }
});

test('init does not touch Claude claude-mem plugin when there was no import', () => {
  const s = sandbox();
  try {
    writeJson(path.join(s.home, '.claude', 'settings.json'), {
      enabledPlugins: {
        'claude-mem@thedotmack': true,
      },
    });
    const result = s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'claude'], {
      env: { ...s.env, PATH: '/usr/bin:/bin' },
    });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const settings = readJson(path.join(s.home, '.claude', 'settings.json'));
    assert.equal(settings.enabledPlugins['claude-mem@thedotmack'], true, 'must not touch claude-mem when no import happened');
    assert.equal(settings.enabledPlugins['aks@aks'], true, 'plugin install should still proceed when no claude-mem import happened');
  } finally {
    s.cleanup();
  }
});

test('broken Claude settings JSON is not overwritten during plugin install', () => {
  const s = sandbox();
  try {
    const settingsFile = path.join(s.home, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, '{broken json');

    const result = s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'claude'], {
      env: { ...s.env, PATH: '/usr/bin:/bin' },
    });
    // Implementation may return non-zero or warn, but must preserve original file.
    const after = fs.readFileSync(settingsFile, 'utf8');
    assert.equal(after, '{broken json', 'broken settings.json must be preserved');
    const combined = `${result.stdout}\n${result.stderr}`;
    assert.match(combined, /broken|invalid|parse|json|settings/i, 'should report the broken settings problem');
    assert.notEqual(result.status, 0, 'init should fail or report error when settings.json is broken and cannot be safely updated');
  } finally {
    s.cleanup();
  }
});

test('aks uninstall removes Claude plugin integration but keeps data and other plugins', () => {
  const s = sandbox();
  try {
    const mock = withMockClaudeOnPath(s);
    const init = s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'claude'], { env: mock.env });
    assert.equal(init.status, 0, init.stderr + init.stdout);

    // Add a foreign plugin entry that must survive.
    const marketplacesFile = path.join(s.home, '.claude', 'plugins', 'known_marketplaces.json');
    const installedFile = path.join(s.home, '.claude', 'plugins', 'installed_plugins.json');
    const settingsFile = path.join(s.home, '.claude', 'settings.json');
    const marketplaces = readJson(marketplacesFile);
    marketplaces.other = { installLocation: '/tmp/other' };
    writeJson(marketplacesFile, marketplaces);
    const installed = readJson(installedFile);
    installed.plugins['other@other'] = [{ scope: 'user', installPath: '/tmp/other', version: '1.0.0' }];
    writeJson(installedFile, installed);
    const settings = readJson(settingsFile);
    settings.enabledPlugins['other@other'] = true;
    settings.enabledPlugins['claude-mem@thedotmack'] = false;
    writeJson(settingsFile, settings);

    const uninstall = s.run(['uninstall', '--json'], { env: mock.env });
    assert.equal(uninstall.status, 0, uninstall.stderr + uninstall.stdout);

    const mAfter = readJson(marketplacesFile);
    assert.equal(mAfter.aks, undefined, 'aks marketplace entry must be removed');
    assert.ok(mAfter.other, 'other marketplace entry must remain');

    const iAfter = readJson(installedFile);
    assert.equal(iAfter.plugins['aks@aks'], undefined, 'aks plugin record must be removed');
    assert.ok(iAfter.plugins['other@other'], 'other plugin record must remain');

    const sAfter = readJson(settingsFile);
    assert.equal(sAfter.enabledPlugins['aks@aks'], undefined, 'aks enabledPlugin must be removed');
    assert.equal(sAfter.enabledPlugins['other@other'], true, 'other plugin must remain enabled');
    assert.equal(sAfter.enabledPlugins['claude-mem@thedotmack'], false, 'claude-mem setting must be preserved');

    assert.ok(fs.existsSync(path.join(s.aksHome, 'data', 'aks.db')), 'AKS data must remain after uninstall');
    assert.ok(fs.existsSync(path.join(s.aksHome, 'config', 'config.json')), 'AKS config must remain after uninstall');

    const claudeMd = fs.existsSync(path.join(s.home, '.claude', 'CLAUDE.md'))
      ? fs.readFileSync(path.join(s.home, '.claude', 'CLAUDE.md'), 'utf8')
      : '';
    assert.doesNotMatch(claudeMd, /aks:managed:start/, 'AKS managed block must be removed from CLAUDE.md');
  } finally {
    s.cleanup();
  }
});

test('aks doctor reports Claude plugin and MCP status', () => {
  const s = sandbox();
  try {
    // Without ~/.claude there should be no erroring claude plugin check (absence is not an error).
    const noClaudeHome = path.join(s.root, 'no-claude-home');
    fs.mkdirSync(noClaudeHome, { recursive: true });
    const initNoClaude = s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'opencode'], {
      env: { ...s.env, HOME: noClaudeHome },
    });
    assert.equal(initNoClaude.status, 0, initNoClaude.stderr + initNoClaude.stdout);
    const doctorNoClaude = s.run(['doctor', '--json'], { env: { ...s.env, HOME: noClaudeHome } });
    assert.equal(doctorNoClaude.status, 0, doctorNoClaude.stderr + doctorNoClaude.stdout);
    const noClaudeReport = JSON.parse(doctorNoClaude.stdout);
    const badClaudeCheck = (noClaudeReport.checks ?? []).find((c) => /claude.*plugin|claude.*mcp/i.test(c.name) && c.status === 'error');
    assert.equal(badClaudeCheck, undefined, 'missing ~/.claude must not produce claude plugin error');

    // With plugin installed, doctor should report claude-plugin and claude-mcp as ok.
    const mock = withMockClaudeOnPath(s);
    const init = s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--agents', 'claude'], { env: mock.env });
    assert.equal(init.status, 0, init.stderr + init.stdout);

    const doctor = s.run(['doctor', '--json'], { env: mock.env });
    assert.equal(doctor.status, 0, doctor.stderr + doctor.stdout);
    const report = JSON.parse(doctor.stdout);
    const names = (report.checks ?? []).map((c) => c.name);
    assert.ok(names.includes('claude-plugin'), `doctor must include claude-plugin check, got: ${names.join(', ')}`);
    assert.ok(names.includes('claude-mcp'), `doctor must include claude-mcp check, got: ${names.join(', ')}`);
    const pluginCheck = report.checks.find((c) => c.name === 'claude-plugin');
    const mcpCheck = report.checks.find((c) => c.name === 'claude-mcp');
    assert.equal(pluginCheck.status, 'ok', `claude-plugin should be ok: ${JSON.stringify(pluginCheck)}`);
    assert.equal(mcpCheck.status, 'ok', `claude-mcp should be ok: ${JSON.stringify(mcpCheck)}`);
  } finally {
    s.cleanup();
  }
});

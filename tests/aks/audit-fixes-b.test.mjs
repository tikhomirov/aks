import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { agentDefinitions, applyAgent, unapplyAgent } from '../../src/aks/agents.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { auditSkill } from '../../src/aks/skills.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-audit-fix-b-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'audit-fix-b-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  const run = (args, { cwd = project, env: extra = {} } = {}) => spawnSync(process.execPath, [bin, ...args], { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = () => json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  const openDb = (file) => new DatabaseSync(path.join(aksHome, 'data', file), { readOnly: true });
  return { root, home, aksHome, project, env, run, json, init, openDb, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('handoff metadata is redacted in storage and on the board', () => {
  const s = sandbox();
  try {
    s.init();
    s.json(['project', 'init', '--code', 'HND', '--skills', 'none']);
    s.json(['task', 'start', 'handoff test', '--tag', 'docs']);
    const token = 'ghp_ABCDEFGHIJKLMNOPQRSTUVWX';
    const result = s.run(['handoff', '--task', 'HND-1', '--from', 'dev', '--to', 'verifier', '--summary', `deploy key ${token}`]);
    assert.equal(result.status, 0, result.stderr);
    const board = s.run(['board', '--task', 'HND-1']);
    assert.equal(board.status, 0, board.stderr);
    assert.ok(!board.stdout.includes(token), `board leaked the token: ${board.stdout}`);
    const db = s.openDb('aks.db');
    try {
      const row = db.prepare("SELECT title, body, metadata FROM memories WHERE key LIKE 'handoff.%'").get();
      assert.ok(row, 'handoff memory not stored');
      for (const value of [row.title, row.body, row.metadata]) assert.ok(!String(value).includes(token), `stored value leaked the token: ${value}`);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('imported session titles are redacted in history', () => {
  const s = sandbox();
  try {
    s.init();
    const opencodeDb = path.join(s.root, 'opencode.db');
    const db = new DatabaseSync(opencodeDb);
    db.exec(`
      CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT, name TEXT);
      CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT, directory TEXT, title TEXT, model TEXT, tokens_input INTEGER DEFAULT 0, tokens_output INTEGER DEFAULT 0, time_created INTEGER, time_updated INTEGER);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
      CREATE TABLE session_part (message_id TEXT, ordinal INTEGER, type TEXT, data TEXT);
    `);
    const token = 'ghp_ABCDEFGHIJKLMNOPQRSTUVWX';
    db.prepare('INSERT INTO project(id, worktree, name) VALUES(?,?,?)').run('prj1', s.project, 'project');
    db.prepare('INSERT INTO session_v2(id, project_id, directory, title, model, time_created, time_updated) VALUES(?,?,?,?,?,?,?)').run('ses1', 'prj1', s.project, `deploy ${token}`, 'model', 1000, 2000);
    db.prepare('INSERT INTO session_message(id, session_id, type, seq, time_created, data) VALUES(?,?,?,?,?,?)').run('m1', 'ses1', 'user', 1, 1000, JSON.stringify({ text: `use ${token}` }));
    db.close();
    const ingested = s.run(['ingest', '--opencode', '--file', opencodeDb]);
    assert.equal(ingested.status, 0, ingested.stderr);
    const history = s.openDb('history.db');
    try {
      const rows = history.prepare('SELECT title FROM sessions').all();
      assert.ok(rows.length >= 1);
      for (const row of rows) assert.ok(!String(row.title).includes(token), `history title leaked: ${row.title}`);
    } finally {
      history.close();
    }
  } finally {
    s.cleanup();
  }
});

test('project remote credentials are not stored or printed', () => {
  const s = sandbox();
  try {
    s.init();
    const git = (args) => {
      const result = spawnSync('git', args, { cwd: s.project, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    };
    git(['init', '-q', '-b', 'main']);
    const token = 'ghp_ABCDEFGHIJKLMNOPQRSTUVWX';
    git(['remote', 'add', 'origin', `https://deploy:${token}@github.com/acme/secret-repo.git`]);
    s.json(['project', 'init', '--code', 'REM', '--skills', 'none']);
    const info = s.run(['project', 'info']);
    assert.equal(info.status, 0, info.stderr);
    assert.ok(!`${info.stdout}${info.stderr}`.includes(token), `project info leaked the token: ${info.stdout}`);
    const db = s.openDb('aks.db');
    try {
      const row = db.prepare('SELECT remote FROM projects WHERE code = ?').get('REM');
      assert.ok(row);
      assert.ok(!String(row.remote).includes(token), `stored remote leaked the token: ${row.remote}`);
      assert.match(String(row.remote), /github\.com\/acme\/secret-repo/);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('unapplyAgent only removes links inside the active skills directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-agent-unapply-'));
  try {
    const p = paths({ home: root });
    fs.mkdirSync(p.activeSkillsDir, { recursive: true });
    const agentSkills = path.join(root, 'agent-skills');
    fs.mkdirSync(agentSkills);
    const foreignTarget = path.join(root, 'config', 'skills', 'active-evil');
    fs.mkdirSync(foreignTarget);
    const foreignLink = path.join(agentSkills, 'foreign');
    fs.symlinkSync(foreignTarget, foreignLink);
    const rules = path.join(root, 'AGENTS.md');
    fs.writeFileSync(rules, 'rules\n');
    unapplyAgent({ name: 'test', rules, skills: [agentSkills] }, { p });
    assert.ok(fs.existsSync(foreignLink), 'a symlink outside the active skills dir was removed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('skills audit does not follow symlinks out of the skill directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-audit-skill-'));
  try {
    const skillDir = path.join(root, 'skill');
    fs.mkdirSync(skillDir);
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: demo\ndescription: Use when testing audit symlinks.\n---\n\n1. Do step.\n2. Check result.\n');
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'leak.mjs'), 'const key = "sk-abcdefghijklmnopqrstuvwx";\n');
    fs.symlinkSync(outside, path.join(skillDir, 'link'));
    const result = auditSkill(path.join(skillDir, 'SKILL.md'));
    assert.ok(!result.errors.some((error) => error.includes('link/')), `audit followed the symlink: ${result.errors.join('; ')}`);
    assert.ok(result.files >= 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('numeric flags are validated instead of silently disabling limits', () => {
  const s = sandbox();
  try {
    s.init();
    for (const args of [['recall', 'anything', '--limit', 'abc'], ['recall', 'anything', '--max-tokens', 'abc'], ['history', 'anything', '--limit', 'abc']]) {
      const result = s.run(args);
      assert.equal(result.status, 1, `aks ${args.join(' ')} should fail: ${result.stdout}`);
      assert.match(result.stderr, /--(limit|max-tokens)/);
    }
  } finally {
    s.cleanup();
  }
});

test('database files are created with private permissions', () => {
  const s = sandbox();
  try {
    s.init();
    for (const name of ['aks.db', 'history.db']) {
      const mode = fs.statSync(path.join(s.aksHome, 'data', name)).mode & 0o777;
      assert.equal(mode, 0o600, `${name} mode is ${mode.toString(8)}`);
    }
  } finally {
    s.cleanup();
  }
});

test('promote refuses to delete an existing destination skill directory', () => {
  const s = sandbox();
  try {
    s.init();
    const learned = s.run(['skills', 'learn', '--name', 'xx', '--description', 'Use when testing the move guard.', '--body', '1. Do step.\n2. Check the result and record it.']);
    assert.equal(learned.status, 0, learned.stderr);
    const dest = path.join(s.aksHome, 'config/skills/active/xx');
    fs.mkdirSync(dest, { recursive: true });
    const canary = path.join(dest, 'canary.txt');
    fs.writeFileSync(canary, 'keep');
    const promoted = s.run(['skills', 'promote', 'xx']);
    assert.equal(promoted.status, 1, `promote should refuse: ${promoted.stdout}`);
    assert.ok(fs.existsSync(canary), 'existing destination content was deleted');
  } finally {
    s.cleanup();
  }
});

test('BB agent rules are managed by bb-plugin-aks, not by the AKS CLI block', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-bb-rules-'));
  try {
    const home = path.join(root, 'home');
    const rules = path.join(home, '.bb', 'AGENTS.md');
    fs.mkdirSync(path.dirname(rules), { recursive: true });
    fs.writeFileSync(rules, '<!-- aks:managed:start -->\n# AKS: memory and work\n- rule\n<!-- aks:managed:end -->\n');
    const bb = agentDefinitions(home).bb;
    assert.equal(bb.pluginManaged, true);
    const p = paths({ home });
    fs.mkdirSync(p.agentsDir, { recursive: true });
    const report = applyAgent(bb, { p });
    assert.equal(report.rules.action, 'removed');
    assert.ok(!fs.readFileSync(rules, 'utf8').includes('aks:managed:start'));
    const again = applyAgent(bb, { p });
    assert.equal(again.rules.action, 'plugin-managed');
    assert.equal(again.rules.changed, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

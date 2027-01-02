import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createKnowledgeStore } from '../../src/aks/api.mjs';
import { agentDefinitions, detectAgents } from '../../src/aks/agents.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-test-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(home, '.config/opencode'), { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(home, '.config/opencode/opencode.json'), `${JSON.stringify({ mcp: { servers: { 'claude-mem': { type: 'local', command: ['x'] } } } }, null, 2)}\n`);
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'demo', dependencies: { laravel: '^11' } }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  const run = (args, { cwd = project } = {}) => spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  return {
    root, home, aksHome, project, env, run, json,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test('init --dry-run does not create files, real init is idempotent and configures OpenCode', () => {
  const s = sandbox();
  try {
    const dry = s.run(['init', '--yes', '--no-import', '--no-skills', '--dry-run']);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /files not written/);
    assert.equal(fs.existsSync(s.aksHome), false, 'dry-run must not create AKS_HOME');
    assert.equal(fs.existsSync(path.join(s.home, '.config/opencode/plugins')), false);

    const first = s.json(['init', '--yes', '--no-import', '--no-skills']);
    assert.equal(first.ok, true);
    assert.ok(fs.existsSync(path.join(s.aksHome, 'config/config.json')));
    assert.ok(fs.existsSync(path.join(s.aksHome, 'data/aks.db')));
    assert.ok(fs.existsSync(path.join(s.aksHome, 'data/history.db')));
    assert.ok(fs.existsSync(path.join(s.aksHome, 'config/policy/bootstrap.md')));
    assert.ok(fs.existsSync(path.join(s.home, '.config/opencode/AGENTS.md')));
    const opencode = JSON.parse(fs.readFileSync(path.join(s.home, '.config/opencode/opencode.json'), 'utf8'));
    assert.ok(opencode.mcp.servers.aks, 'AKS MCP must be registered');
    assert.ok(opencode.mcp.servers['claude-mem'], '--no-import must not disable claude-mem');
    assert.equal(first.diagnostics.ok, true);
    assert.equal(first.timers.files.length, 14);

    const agentsBefore = fs.readFileSync(path.join(s.home, '.config/opencode/AGENTS.md'), 'utf8');
    const timerFile = path.join(s.aksHome, 'systemd/aks-capture.service');
    const timerBefore = fs.statSync(timerFile).mtimeMs;
    const second = s.json(['init', '--yes', '--no-import', '--no-skills']);
    assert.equal(second.ok, true);
    assert.equal(fs.readFileSync(path.join(s.home, '.config/opencode/AGENTS.md'), 'utf8'), agentsBefore);
    assert.equal(fs.statSync(timerFile).mtimeMs, timerBefore);
    assert.equal(second.timers.files.filter((f) => f.action === 'kept').length, 14);
  } finally {
    s.cleanup();
  }
});

test('memory lifecycle: remember, recall budget, get, supersede, feedback, forget', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const created = s.json(['remember', 'I prefer Pest for tests', '--scope', 'global', '--type', 'preference', '--key', 'testing.framework']);
    assert.equal(created.action, 'created');
    const id = created.memory.id;

    const reinforced = s.json(['remember', 'I prefer Pest for tests', '--scope', 'global', '--key', 'testing.framework']);
    assert.equal(reinforced.action, 'reinforced');
    assert.equal(reinforced.memory.evidence_count, 2);

    const hit = s.json(['recall', 'Pest', '--brief']);
    assert.equal(hit.items.length, 1);
    assert.ok(hit.tokens <= 600);

    const full = s.json(['get', `m_${id}`]);
    assert.equal(full.key, 'testing.framework');

    const conflict = s.run(['remember', 'Now I prefer PHPUnit', '--scope', 'global', '--type', 'preference', '--key', 'testing.framework', '--json']);
    assert.equal(conflict.status, 2, 'conflict must be reported');
    const candidate = JSON.parse(conflict.stdout);
    assert.equal(candidate.action, 'conflict');
    assert.equal(candidate.memory.status, 'proposed');
    assert.equal(s.json(['resolve', `m_${candidate.memory.id}`]).status, 'active');
    const old = s.json(['get', `m_${id}`]);
    assert.equal(old.status, 'superseded');

    const replaced = s.json(['remember', 'Pest only', '--scope', 'global', '--key', 'testing.framework', '--replace']);
    assert.equal(replaced.action, 'replaced');
    assert.equal(replaced.memory.revision, 2);

    const wrong = s.json(['feedback', `m_${replaced.memory.id}`, '--wrong']);
    assert.ok(wrong.confidence < 0.8);
    const archived = s.json(['forget', `m_${replaced.memory.id}`]);
    assert.equal(archived.status, 'archived');
  } finally {
    s.cleanup();
  }
});

test('project isolation and secrets redaction', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    s.json(['project', 'init', '--code', 'DEM']);
    s.json(['remember', 'PHPUnit is used in this project', '--scope', 'project', '--type', 'rule', '--key', 'tests.runner']);
    s.json(['remember', 'Globally I prefer Pest', '--scope', 'global', '--type', 'preference', '--key', 'tests.pref']);
    const secret = s.json(['remember', 'Key sk-1234567890abcdefghijklmnopqrstuv', '--scope', 'global', '--key', 'secret.test']);
    assert.doesNotMatch(secret.memory.body, /sk-1234567890/);
    assert.match(secret.memory.body, /REDACTED/);

    const own = s.json(['recall', 'PHPUnit', '--brief']);
    assert.equal(own.items.length, 1);
    const other = path.join(s.root, 'other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'package.json'), '{"name":"other"}');
    s.json(['project', 'init', '--code', 'OTH'], { cwd: other });
    const foreign = s.json(['recall', 'PHPUnit', '--brief'], { cwd: other });
    assert.equal(foreign.items.length, 0, 'project facts must not leak to another project');
    const global = s.json(['recall', 'Pest', '--brief'], { cwd: other });
    assert.equal(global.items.length, 1, 'global facts are visible everywhere');
    const info = s.json(['project', 'info'], { cwd: other });
    assert.equal(info.name, 'other');
    assert.ok(Array.isArray(info.domains));
  } finally {
    s.cleanup();
  }
});

test('project init requires code and manages tasks, TASKS.md and reports', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const invalidCode = s.run(['project', 'init', '--code', 'ab']);
    assert.equal(invalidCode.status, 1);
    assert.match(invalidCode.stderr, /three uppercase Latin/);

    const dry = s.json(['project', 'init', '--code', 'DRY', '--dry-run']);
    assert.equal(dry.dryRun, true);
    assert.equal(fs.existsSync(path.join(s.project, 'AGENTS.md')), false);
    assert.equal(s.json(['project', 'list']).length, 0);

    const init = s.json(['project', 'init', '--code', 'abc']);
    assert.equal(init.code, 'ABC');
    assert.equal(init.project.code, 'ABC');
    for (const dir of ['handoff', 'knowledge', 'reports']) {
      assert.ok(fs.existsSync(path.join(s.project, '.ai', dir)), `missing .ai/${dir}`);
    }
    assert.equal(fs.existsSync(path.join(s.project, 'Reports')), false, 'root Reports/ must not be created');
    for (const file of ['TASKS.md', 'quality.yml', 'INDEX.md', 'glossary.md', 'knowledge/stack.md']) {
      assert.ok(fs.existsSync(path.join(s.project, '.ai', file)), `missing .ai/${file}`);
    }
    assert.equal(fs.existsSync(path.join(s.project, '.project-id')), false);
    assert.equal(fs.existsSync(path.join(s.project, '.ai', 'knowledge', 'Proposals')), false);
    const agents = fs.readFileSync(path.join(s.project, 'AGENTS.md'), 'utf8');
    assert.match(agents, /Project code: `ABC`/);
    const changedCode = s.run(['project', 'init', '--code', 'XYZ']);
    assert.equal(changedCode.status, 1);
    assert.match(changedCode.stderr, /already has code|Changing code/);
    const quality = fs.readFileSync(path.join(s.project, '.ai', 'quality.yml'), 'utf8');
    assert.match(quality, /quality_level: 1/);
    assert.match(quality, /pass: 5/);

    const other = path.join(s.root, 'other-code');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'package.json'), '{"name":"other-code"}');
    const duplicate = s.run(['project', 'init', '--code', 'ABC'], { cwd: other });
    assert.equal(duplicate.status, 1);
    assert.match(duplicate.stderr, /is already taken/);

    const first = s.json(['task', 'start', 'Fix duplicate webhooks', '--tag', 'docs']);
    assert.equal(first.task.id, 'ABC-1');
    assert.equal(first.task.status, 'in_progress');
    const second = s.json(['task', 'start', 'Set up orders export to iiko', '--tag', 'docs']);
    assert.equal(second.task.id, 'ABC-2');
    const tooLong = s.run(['task', 'start', 'x'.repeat(101), '--tag', 'docs']);
    assert.equal(tooLong.status, 1);
    assert.match(tooLong.stderr, /100/);
    const third = s.json(['task', 'start', 'Third task', '--tag', 'non-code']);
    assert.equal(third.task.id, 'ABC-3', 'rejected task must not consume a number');

    const tasksFile = path.join(s.project, '.ai', 'TASKS.md');
    let mirror = fs.readFileSync(tasksFile, 'utf8');
    assert.match(mirror, /\| ID \| Description \| Status \|/);
    assert.match(mirror, /in progress/);
    assert.match(mirror, /ABC-3/);
    assert.match(mirror, /\|---\|---\|---\|\n\| ABC-1 \|/, 'table rows must directly follow the header (no blank line)');

    s.json(['task', 'status', 'ABC-1', 'blocked']);
    mirror = fs.readFileSync(tasksFile, 'utf8');
    assert.match(mirror, /blocked/);

    assert.equal(s.json(['task', 'done', 'ABC-2']).task.status, 'done');

    const scoreWithoutReport = s.run(['task', 'done', 'ABC-1', '--score', '8']);
    assert.equal(scoreWithoutReport.status, 1);
    assert.match(scoreWithoutReport.stderr, /report/i);

    assert.equal(s.json(['task', 'report', 'ABC-1']).action, 'created');
    assert.ok(fs.existsSync(path.join(s.project, '.ai', 'reports', 'ABC-1.md')));
    assert.equal(fs.existsSync(path.join(s.project, 'Reports')), false);
    const low = s.json(['task', 'done', 'ABC-1', '--score', '4', '--report']);
    assert.equal(low.task.status, 'not_done');
    assert.equal(low.task.score, 4);

    s.json(['task', 'report', 'ABC-3']);
    const reportWithoutScore = s.run(['task', 'done', 'ABC-3', '--report']);
    assert.equal(reportWithoutScore.status, 1);
    assert.match(reportWithoutScore.stderr, /score/i);

    const wrongName = s.run(['task', 'done', 'ABC-3', '--score', '8', '--report', '.ai/reports/other.md']);
    assert.equal(wrongName.status, 1);
    assert.match(wrongName.stderr, /Report name is fixed/);

    const high = s.json(['task', 'done', 'ABC-3', '--score', '8', '--report', '.ai/reports/ABC-3.md']);
    assert.equal(high.task.status, 'done');
    assert.equal(high.task.score, 8);
    assert.equal(high.task.report_path, '.ai/reports/ABC-3.md');
    const shown = s.json(['task', 'show', 'ABC-3']);
    assert.equal(shown.quality_level, 1);
    assert.ok(shown.events.some((event) => event.to_status === 'done'));

    const reopened = s.json(['task', 'reopen', 'ABC-1']);
    assert.equal(reopened.task.status, 'in_progress');
    assert.equal(reopened.task.score, null);
    s.json(['task', 'status', 'ABC-1', 'blocked']);
    assert.equal(s.json(['task', 'done', 'ABC-1']).task.status, 'done');
    const badTransition = s.run(['task', 'status', 'ABC-1', 'blocked']);
    assert.equal(badTransition.status, 1);
    assert.match(badTransition.stderr, /Cannot move/);

    fs.writeFileSync(tasksFile, 'manual edit\n');
    s.json(['task', 'sync']);
    mirror = fs.readFileSync(tasksFile, 'utf8');
    assert.doesNotMatch(mirror, /manual edit/);
    assert.match(mirror, /done/);
    const doneList = s.json(['task', 'list', '--status', 'done']);
    assert.equal(doneList.length, 3);
    fs.rmSync(tasksFile);
    const reinit = s.json(['project', 'init', '--code', 'ABC']);
    assert.equal(reinit.project.code, 'ABC');
    assert.match(fs.readFileSync(tasksFile, 'utf8'), /ABC-3/);
  } finally {
    s.cleanup();
  }
});

test('project init derives code from project name', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const derived = s.json(['project', 'init']);
    // sandbox project dir is named 'project' -> code PRO
    assert.equal(derived.code, 'PRO');
    const dir2 = path.join(s.root, 'acme-payments-gateway');
    fs.mkdirSync(dir2, { recursive: true });
    const derived2 = s.json(['project', 'init', '--name', 'Acme Payments Gateway'], { cwd: dir2 });
    assert.equal(derived2.code, 'ACM');
  } finally {
    s.cleanup();
  }
});

test('project upgrade migrates Memory to handoff and preserves proposals in backup', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const init = s.json(['project', 'init', '--code', 'DEM']);
    assert.equal(init.code, 'DEM');

    fs.writeFileSync(path.join(s.project, '.ai', 'handoff', 'NOW.md'), '# Now\n\nhandoffword\n');
    fs.mkdirSync(path.join(s.project, 'Reports'), { recursive: true });
    fs.writeFileSync(path.join(s.project, 'Reports', 'DEM-1.md'), '# Report\n\nreportword\n');
    const imported = s.json(['import', 'markdown']);
    assert.equal(imported.imported, 1);
    assert.equal(imported.results[0].scope, 'task');
    assert.equal(s.json(['recall', 'handoffword', '--scope', 'task', '--brief']).items.length, 1);
    assert.equal(s.json(['recall', 'reportword', '--brief']).items.length, 0, 'Reports must not be imported');

    const other = path.join(s.root, 'legacy-project');
    fs.mkdirSync(path.join(other, '.ai', 'Memory'), { recursive: true });
    fs.mkdirSync(path.join(other, '.ai', 'Knowledge', 'Proposals'), { recursive: true });
    fs.writeFileSync(path.join(other, 'package.json'), '{"name":"legacy-project"}');
    fs.writeFileSync(path.join(other, '.ai', 'Memory', 'NOW.md'), '# Now\n\nlegacyword\n');
    fs.writeFileSync(path.join(other, '.ai', 'Knowledge', 'Proposals', 'idea.md'), '# Hypothesis\n');
    fs.writeFileSync(path.join(other, '.project-id'), 'p_legacy\n');

    const upgraded = s.json(['project', 'init', '--code', 'UPG', '--upgrade', '--migrate-docs', 'none'], { cwd: other });
    assert.ok(fs.existsSync(path.join(other, '.ai', 'handoff', 'NOW.md')));
    assert.equal(fs.existsSync(path.join(other, '.ai', 'Memory')), false);
    assert.equal(fs.existsSync(path.join(other, '.ai', 'HANDOFF')), false);
    assert.equal(fs.existsSync(path.join(other, '.ai', 'Knowledge', 'Proposals')), false);
    assert.equal(fs.existsSync(path.join(other, '.ai', 'knowledge', 'Proposals')), false);
    assert.equal(fs.existsSync(path.join(other, '.project-id')), false);
    assert.ok(upgraded.report.some((entry) => entry.action === 'renamed-from'));
    assert.ok(upgraded.report.some((entry) => entry.action === 'preserved-in-backup'));
    const backups = fs.readdirSync(path.join(s.aksHome, 'data', 'backups'));
    assert.ok(backups.some((name) => name.startsWith('project-')));
  } finally {
    s.cleanup();
  }
});

test('project init detects stack and keeps project skills separate from global skills', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    fs.writeFileSync(path.join(s.project, 'composer.json'), JSON.stringify({
      require: { php: '^8.3', 'laravel/framework': '^11.0' },
      'require-dev': { 'pestphp/pest': '^3.0', 'phpstan/phpstan': '^1.11', 'laravel/pint': '^1.0' },
    }));
    fs.writeFileSync(path.join(s.project, 'package.json'), JSON.stringify({
      name: 'demo',
      engines: { node: '>=22' },
      devDependencies: { react: '^18.0', vite: '^5.0' },
    }));
    fs.mkdirSync(path.join(s.project, 'app'), { recursive: true });
    fs.mkdirSync(path.join(s.project, 'tests'), { recursive: true });
    fs.mkdirSync(path.join(s.project, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(s.project, 'README.md'), '# Demo\n\n## Orders\n\n## Webhooks\n');
    const body = path.join(s.root, 'body.md');
    fs.writeFileSync(body, '1. Follow project rules.\n2. Check the result and tests.\n');
    for (const [name, description] of [
      ['laraway', 'Use when working with Laravel.'],
      ['laravel-strict', 'Use when checking strict Laravel code.'],
      ['pest-testing', 'Use when writing Pest tests.'],
    ]) {
      s.json(['skills', 'learn', '--name', name, '--description', description, '--file', body, '--active']);
    }

    const init = s.json(['project', 'init', '--code', 'LAR', '--migrate-docs', 'none']);
    assert.ok(init.detection.stack.languages.includes('php'));
    assert.ok(init.detection.stack.frameworks.includes('laravel'));
    assert.equal(init.detection.stack.versions.php, '8.3');
    assert.deepEqual(init.detection.tooling.tests, ['pest']);
    assert.deepEqual(init.detection.tooling.lint, ['pint']);
    assert.deepEqual(init.detection.tooling.static, ['phpstan']);
    assert.deepEqual(init.detection.tooling.ci, ['github-actions']);
    assert.ok(init.detection.concepts.includes('Orders'));
    assert.ok(init.skills.selected.includes('pest-testing'));
    assert.ok(!init.skills.selected.includes('laraway'), 'choice skills wait for the human');
    assert.ok(init.skills.choices.some((choice) => choice.group === 'laravel-style' && choice.recommended === 'laraway'));
    assert.equal(fs.existsSync(path.join(s.project, '.agents', 'skills', 'pest-testing')), false, 'global skills must not be symlinked into a project');
    assert.equal(fs.existsSync(path.join(s.project, '.agents', 'skills', 'laraway')), false);

    const linked = s.json(['project', 'skills', 'link', 'laraway']);
    assert.deepEqual(linked.linked, []);
    assert.match(linked.note, /not linked/i);
    assert.equal(fs.existsSync(path.join(s.project, '.agents', 'skills', 'laraway')), false);
    const missing = s.run(['project', 'skills', 'link', 'nope']);
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /nope/);
  } finally {
    s.cleanup();
  }
});

test('history ingest, search, reflect and markdown import', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const opencodeDb = path.join(s.root, 'opencode.db');
    const db = new DatabaseSync(opencodeDb);
    db.exec(`
      CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT, name TEXT);
      CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT, directory TEXT, title TEXT, model TEXT, tokens_input INTEGER DEFAULT 0, tokens_output INTEGER DEFAULT 0, time_created INTEGER, time_updated INTEGER);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
      CREATE TABLE session_part (message_id TEXT, ordinal INTEGER, type TEXT, data TEXT);
    `);
    db.prepare('INSERT INTO project(id, worktree, name) VALUES(?,?,?)').run('prj1', s.project, 'project');
    db.prepare('INSERT INTO session_v2(id, project_id, directory, title, model, time_created, time_updated) VALUES(?,?,?,?,?,?,?)').run('ses1', 'prj1', s.project, 'Setup', 'model', 1000, 2000);
    db.prepare('INSERT INTO session_message(id, session_id, type, seq, time_created, data) VALUES(?,?,?,?,?,?)').run('m1', 'ses1', 'user', 1, 1000, JSON.stringify({ text: 'Decided to use PostgreSQL for storage.' }));
    db.prepare('INSERT INTO session_message(id, session_id, type, seq, time_created, data) VALUES(?,?,?,?,?,?)').run('m2', 'ses1', 'assistant', 2, 1100, JSON.stringify({ text: '' }));
    db.prepare('INSERT INTO session_part(message_id, ordinal, type, data) VALUES(?,?,?,?)').run('m2', 0, 'text', JSON.stringify({ text: 'Accepted, PostgreSQL.' }));
    db.close();

    const ingested = s.run(['ingest', '--opencode', '--file', opencodeDb]);
    assert.equal(ingested.status, 0, ingested.stderr);
    const history = s.json(['history', 'PostgreSQL', '--brief']);
    assert.ok(history.items.length >= 2, 'history search should find user and assistant turns');

    const reflected = s.json(['reflect']);
    assert.ok(reflected.created >= 1);
    const proposed = s.json(['recall', 'PostgreSQL', '--include-proposed', '--brief']);
    assert.ok(proposed.items.some((item) => item.status === 'proposed' && item.source.startsWith('reflect')));

    const markdown = path.join(s.root, 'fact.md');
    fs.writeFileSync(markdown, '---\nname: deploy\ndescription: Deploy via rsync\nmetadata:\n  type: project\n---\nDeploy goes via rsync.\n');
    const imported = s.json(['import', 'markdown', markdown]);
    assert.equal(imported.imported, 1);
    const found = s.json(['recall', 'rsync', '--brief', '--scope', 'global']);
    assert.equal(found.items.length, 1);
    assert.equal(found.items[0].key, 'legacy.deploy');
  } finally {
    s.cleanup();
  }
});

test('skills draft gate, audit, promote, link and curate', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const bad = s.run(['skills', 'learn', '--name', 'bad-skill', '--description', 'just description', '--body', 'too little text']);
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /error|not created/i);

    const skillFile = path.join(s.root, 'SKILL.md');
    fs.writeFileSync(skillFile, '# Check\n1. Run checks.\n2. Make sure tests pass.\n\n## Verification\n- test passes.\n');
    const learned = s.json(['skills', 'learn', '--name', 'deploy-check', '--description', 'Use when you need to verify deploy.', '--file', skillFile]);
    assert.equal(learned.status, 'draft');
    assert.ok(fs.existsSync(path.join(s.aksHome, 'config/skills/drafts/deploy-check/SKILL.md')));

    const listDraft = s.json(['skills', 'draft']);
    assert.equal(listDraft.length, 1);
    const promoted = s.json(['skills', 'promote', 'deploy-check']);
    assert.equal(promoted.skill.status, 'active');
    assert.ok(fs.existsSync(path.join(s.home, '.config/opencode/skills/deploy-check/SKILL.md')));

    // Archiving must remove the agent link instead of leaving a broken symlink.
    const smokeFile = path.join(s.root, 'smoke.md');
    fs.writeFileSync(smokeFile, '# Smoke\n1. Run smoke.\n2. Check result.\n\n## Verification\n- smoke passes.\n');
    s.json(['skills', 'learn', '--name', 'smoke-check', '--description', 'Use when running smoke checks.', '--file', smokeFile]);
    s.json(['skills', 'archive', 'deploy-check']);
    s.json(['skills', 'promote', 'smoke-check']);
    const opencodeSkills = fs.readdirSync(path.join(s.home, '.config/opencode/skills'));
    assert.equal(opencodeSkills.includes('deploy-check'), false, 'archived skill link must be removed');
    assert.ok(opencodeSkills.includes('smoke-check'));

    const audit = s.run(['skills', 'audit']);
    assert.equal(audit.status, 0, audit.stdout);
    const missing = s.run(['skills', 'audit', path.join(s.root, 'missing', 'SKILL.md')]);
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /could not read/);
    assert.doesNotMatch(missing.stderr, /TypeError|ENOENT/);
    const missingJson = s.run(['skills', 'audit', path.join(s.root, 'missing', 'SKILL.md'), '--json']);
    assert.equal(missingJson.status, 1);
    assert.equal(JSON.parse(missingJson.stdout).errors.length, 1);
    const emptyDir = path.join(s.root, 'empty-skill');
    fs.mkdirSync(emptyDir);
    assert.match(s.run(['skills', 'audit', emptyDir]).stdout, /could not read/);

    const refreshed = s.json(['skills', 'list']);
    assert.equal(refreshed.filter((item) => item.status === 'active').length, 1);
    const curate = s.json(['skills', 'curate', '--dry-run']);
    assert.equal(curate.dryRun, true);
  } finally {
    s.cleanup();
  }
});

test('init imports claude-mem archive and disables its runtime after import', () => {
  const s = sandbox();
  try {
    const cmDir = path.join(s.home, '.claude-mem');
    fs.mkdirSync(cmDir, { recursive: true });
    const cmDb = path.join(cmDir, 'claude-mem.db');
    const db = new DatabaseSync(cmDb);
    db.exec(`
      CREATE TABLE observations (id INTEGER PRIMARY KEY, project TEXT, title TEXT, subtitle TEXT, facts TEXT, narrative TEXT, text TEXT, created_at_epoch INTEGER);
      CREATE TABLE session_summaries (id INTEGER PRIMARY KEY, project TEXT, request TEXT, investigated TEXT, learned TEXT, completed TEXT, next_steps TEXT, notes TEXT, created_at_epoch INTEGER);
    `);
    db.prepare('INSERT INTO observations(project, title, facts, narrative, created_at_epoch) VALUES(?,?,?,?,?)').run('demo', 'Nginx setup', 'We use a unix socket', 'Checked config', 1700000000000);
    db.prepare('INSERT INTO session_summaries(project, request, learned, created_at_epoch) VALUES(?,?,?,?)').run('demo', 'Configure proxy', 'Proxy works', 1700000001000);
    db.close();

    const plugins = path.join(s.home, '.config/opencode/plugins');
    fs.mkdirSync(plugins, { recursive: true });
    fs.writeFileSync(path.join(plugins, 'claude-mem.js'), '// legacy plugin\n');

    const result = s.json(['init', '--yes', '--no-skills', '--no-timers']);
    assert.equal(result.ok, true);
    assert.equal(result.imports.claudeMem.observations, 1);
    assert.equal(result.imports.claudeMem.summaries, 1);
    assert.equal(result.claudeMemRuntime.mcpRemoved, true);
    assert.equal(fs.existsSync(path.join(plugins, 'claude-mem.js')), false);
    assert.equal(fs.existsSync(path.join(plugins, 'disabled/claude-mem.js')), true);
    const opencode = JSON.parse(fs.readFileSync(path.join(s.home, '.config/opencode/opencode.json'), 'utf8'));
    assert.equal(opencode.mcp.servers['claude-mem'], undefined);
    assert.ok(opencode.mcp.servers.aks);
    const config = JSON.parse(fs.readFileSync(path.join(s.aksHome, 'config/config.json'), 'utf8'));
    assert.equal(config.claudeMem.imported, true);
    assert.equal(config.claudeMem.disabled, true);
    const found = s.json(['history', 'unix socket', '--brief']);
    assert.equal(found.items.length, 1);
    assert.equal(found.items[0].agent, 'claude-mem');
    const doctor = s.json(['doctor']);
    assert.ok(doctor.checks.find((c) => c.name === 'claude-mem').status === 'ok');
  } finally {
    s.cleanup();
  }
});

test('skills sync installs internal and external repository skills', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const ownRepo = path.join(s.root, 'own-skills');
    const writeSkill = (name, description, body = '1. Do step.\n2. Check result.\n') => {
      const dir = path.join(ownRepo, 'skills', name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`);
    };
    const git = (args) => {
      const result = spawnSync('git', args, { cwd: ownRepo, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    };
    writeSkill('demo-skill', 'Use when syncing demo skills.');
    writeSkill('agent-owned', 'Use when testing agent conflicts.');
    git(['init', '-q', '-b', 'main']);
    git(['add', '.']);
    git(['-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '-qm', 'init']);

    const manifest = path.join(s.root, 'sources.json');
    fs.writeFileSync(manifest, `${JSON.stringify({
      version: 1,
      sources: [
        { name: 'aks', type: 'local', path: path.join(repoRoot, 'skills/aks'), origin: 'system', locked: true },
        { name: 'own', type: 'local', path: path.join(ownRepo, 'skills'), origin: 'external' },
      ],
    }, null, 2)}\n`);

    s.json(['skills', 'learn', '--name', 'agent-owned', '--description', 'Use when checking conflicts.', '--body', '1. Do action first.\n2. Then check result and record output.', '--active']);
    fs.mkdirSync(path.join(s.home, '.bb'), { recursive: true });

    const first = s.json(['skills', 'sync', '--manifest', manifest, '--agent', 'bb']);
    assert.equal(first.ok, true);
    const installed = first.installed.map((item) => item.name);
    assert.ok(installed.includes('memory-protocol'));
    assert.ok(installed.includes('ai-docs-setup'));
    assert.ok(installed.includes('demo-skill'));
    assert.ok(first.conflicts.some((item) => item.name === 'agent-owned' && item.reason === 'origin:agent'));
    for (const name of ['memory-protocol', 'ai-docs-setup', 'demo-skill']) {
      assert.ok(fs.existsSync(path.join(s.home, '.config/opencode/skills', name, 'SKILL.md')));
      assert.ok(fs.existsSync(path.join(s.home, '.bb/skills', name, 'SKILL.md')), `BB skill link missing: ${name}`);
    }
    // System skills are installed into their own directory, separate from
    // skills installed on top (external/agent).
    for (const name of ['memory-protocol', 'ai-docs-setup']) {
      assert.ok(fs.existsSync(path.join(s.aksHome, 'config/skills/system', name, 'SKILL.md')), `system skill missing: ${name}`);
      assert.ok(!fs.existsSync(path.join(s.aksHome, 'config/skills/active', name, 'SKILL.md')), `system skill must not leak into active: ${name}`);
    }
    assert.ok(fs.existsSync(path.join(s.aksHome, 'config/skills/active', 'demo-skill', 'SKILL.md')), 'external skill must be in active dir');
    const list = s.json(['skills', 'list']);
    const origins = Object.fromEntries(list.map((row) => [row.name, row.origin]));
    assert.equal(origins['memory-protocol'], 'system');
    assert.equal(origins['demo-skill'], 'external');
    assert.equal(origins['agent-owned'], 'agent');

    const second = s.json(['skills', 'sync', '--manifest', manifest]);
    assert.equal(second.installed.length, 0);
    assert.ok(second.kept.some((item) => item.name === 'demo-skill'));

    writeSkill('demo-skill', 'Use when syncing updated demo skills.', '1. Updated step.\n2. Check result.');
    git(['add', '.']);
    git(['-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '-qm', 'update']);
    const updated = s.json(['skills', 'sync', '--manifest', manifest]);
    assert.ok(updated.updated.some((item) => item.name === 'demo-skill'));
    assert.ok(fs.readdirSync(path.join(s.aksHome, 'data/archive/skills-conflicts')).some((name) => name.startsWith('demo-skill-')));

    const sources = s.json(['skills', 'sources', '--manifest', manifest]);
    assert.ok(sources.sources.find((source) => source.name === 'own').skills.includes('demo-skill'));

    const archive = s.run(['skills', 'archive', 'memory-protocol']);
    assert.equal(archive.status, 1);
    assert.match(archive.stderr, /locked/);

    const overwrite = s.run(['skills', 'learn', '--name', 'demo-skill', '--description', 'Use when checking protection.', '--body', '1. Do action first.\n2. Then check result and record output.']);
    assert.equal(overwrite.status, 1);
    assert.match(overwrite.stdout, /is managed by source/);
  } finally {
    s.cleanup();
  }
});

test('doctor, selftest, export, backup, mcp and uninstall', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills']);
    s.json(['project', 'init', '--code', 'DEM']);
    const projectId = s.json(['project', 'info']).id;
    s.json(['remember', 'General fact about Docker', '--scope', 'project', '--project', projectId, '--key', 'docker.note']);
    const doctor = s.json(['doctor', '--project']);
    assert.equal(doctor.ok, true);
    const selftest = s.json(['selftest']);
    assert.equal(selftest.ok, true);
    const exported = s.json(['export']);
    assert.equal(exported.memories, 1);
    assert.ok(fs.existsSync(path.join(exported.out, 'MEMORY.md')));
    const backup = s.json(['backup']);
    assert.ok(backup.report.every((r) => r.action === 'created'));

    const unbound = spawnSync(process.execPath, [bin, 'mcp'], {
      env: s.env,
      encoding: 'utf8',
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_recall', arguments: { query: 'Docker' } } }) + '\n',
    });
    assert.equal(unbound.status, 0, unbound.stderr);
    const unboundResult = JSON.parse(unbound.stdout.trim().split('\n')[0]).result;
    assert.equal(unboundResult.isError, true);
    assert.equal(unboundResult.content[0].text, 'Error: Registered project ID binding is required');

    const mcp = spawnSync(process.execPath, [bin, 'mcp'], {
      env: { ...s.env, AKS_PROJECT_ID: projectId },
      encoding: 'utf8',
      input: [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'memory_recall', arguments: { query: 'Docker', brief: true } } }),
      ].join('\n') + '\n',
    });
    assert.equal(mcp.status, 0, mcp.stderr);
    const responses = mcp.stdout.trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(responses[0].result.serverInfo.name, 'aks');
    assert.deepEqual(responses[1].result.tools.map((t) => t.name), [
      'memory_recall',
      'memory_get',
      'history_search',
      'memory_remember',
      'skills_categories',
      'skills_list',
      'skills_search',
      'skills_get',
      'task_board',
      'skills_learn',
      'strategy',
      'plan',
      'cycle',
      'decision',
    ]);
    assert.match(responses[2].result.content[0].text, /Docker/);

    const uninstalled = s.json(['uninstall']);
    assert.ok(uninstalled.removed.length >= 6);
    assert.equal(fs.existsSync(path.join(s.home, '.config/opencode/AGENTS.md')), true);
    assert.doesNotMatch(fs.readFileSync(path.join(s.home, '.config/opencode/AGENTS.md'), 'utf8'), /aks:managed/);
    const purged = s.json(['uninstall', '--purge', '--yes']);
    assert.equal(purged.purged, true);
    assert.equal(fs.existsSync(s.aksHome), false);
  } finally {
    s.cleanup();
  }
});

test('skills learn accepts stdin via --file -, report uses custom quality threshold', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const body = '# Release check\n1. Run tests.\n2. Check the changelog and tag the release.\n';
    const learned = spawnSync(
      process.execPath,
      [bin, 'skills', 'learn', '--name', 'release-check', '--description', 'Use when preparing a release.', '--file', '-', '--json'],
      { cwd: s.project, env: s.env, input: body, encoding: 'utf8' },
    );
    assert.equal(learned.status, 0, learned.stderr);
    const result = JSON.parse(learned.stdout);
    assert.equal(result.status, 'draft');
    assert.ok(fs.existsSync(path.join(s.aksHome, 'config/skills/drafts/release-check/SKILL.md')));

    s.json(['project', 'init', '--code', 'REL', '--migrate-docs', 'none']);
    const quality = path.join(s.project, '.ai', 'quality.yml');
    fs.writeFileSync(quality, [
      'quality_level: 2',
      'max: 10',
      'pass: 7',
      'groups:',
      '  - name: Result',
      '    max: 10',
      '    levels:',
      '      "0": "not done"',
      '      "10": "done"',
      '',
    ].join('\n'));
    const task = s.json(['task', 'start', 'Check release flow', '--kind', 'docs']);
    const report = s.json(['task', 'report', task.task.id, '--force']);
    const reportText = fs.readFileSync(report.file, 'utf8');
    assert.match(reportText, /Score: —\/10\. Pass threshold: 7\. Criteria: \.ai\/quality\.yml\./);

    const low = s.json(['task', 'done', task.task.id, '--score', '6', '--report']);
    assert.equal(low.task.status, 'not_done');
    s.json(['task', 'reopen', task.task.id]);
    const high = s.json(['task', 'done', task.task.id, '--score', '8', '--report']);
    assert.equal(high.task.status, 'done');
  } finally {
    s.cleanup();
  }
});

test('MCP disables its tools when AKS_MCP_DISABLE=1', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const result = spawnSync(process.execPath, [bin, 'mcp'], {
      cwd: s.project,
      env: { ...s.env, AKS_MCP_DISABLE: '1' },
      encoding: 'utf8',
      input: [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'memory_recall', arguments: { query: 'Docker' } } }),
      ].join('\n') + '\n',
    });
    assert.equal(result.status, 0, result.stderr);
    const responses = result.stdout.trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(responses[0].result.serverInfo.name, 'aks');
    assert.deepEqual(responses[1].result.tools, []);
    assert.equal(responses[2].result.isError, true);
    assert.match(responses[2].result.content[0].text, /disabled/i);
  } finally {
    s.cleanup();
  }
});

test('MCP does not create projects from unregistered cwd and supports AKS_PROJECT_ID', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const outside = path.join(s.root, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'package.json'), JSON.stringify({ name: 'outside' }));
    const callRemember = (cwd, env, args) => spawnSync(process.execPath, [bin, 'mcp'], {
      cwd,
      env,
      encoding: 'utf8',
      input: [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memory_remember', arguments: args } }),
      ].join('\n') + '\n',
    });

    const rejected = callRemember(outside, s.env, { text: 'Outside fact', scope: 'project' });
    assert.equal(rejected.status, 0, rejected.stderr);
    const rejectedResponses = rejected.stdout.trim().split('\n').map((line) => JSON.parse(line));
    const rejectedText = rejectedResponses.find((r) => r.id === 2).result.content[0].text;
    assert.match(rejectedText, /project/i);
    const projectsAfterReject = s.json(['project', 'list']);
    assert.equal(projectsAfterReject.some((row) => row.path === outside), false, 'MCP must not auto-create a project from an unregistered cwd');

    const initialized = s.json(['project', 'init', '--code', 'DEM']);
    const projectId = initialized.project.id;
    const remembered = callRemember(outside, { ...s.env, AKS_PROJECT_ID: projectId }, { text: 'Explicit project fact', scope: 'project', key: 'mcp.env.project' });
    assert.equal(remembered.status, 0, remembered.stderr);
    const rememberedResponses = remembered.stdout.trim().split('\n').map((line) => JSON.parse(line));
    const rememberedText = rememberedResponses.find((r) => r.id === 2).result.content[0].text;
    assert.match(rememberedText, /created:/);
    const info = s.json(['project', 'info'], { cwd: s.project });
    assert.equal(info.id, projectId);
  } finally {
    s.cleanup();
  }
});

test('managed bootstrap prefers session AKS tools over CLI-only instructions', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const agents = fs.readFileSync(path.join(s.home, '.config/opencode/AGENTS.md'), 'utf8');
    assert.match(agents, /AKS tools available in this session/i);
    assert.match(agents, /CLI/i);
    assert.match(agents, /memory_recall/i);
    assert.doesNotMatch(agents, /Need a past decision, rule or preference: `aks recall/);
    const policy = fs.readFileSync(path.join(s.aksHome, 'config/policy/bootstrap.md'), 'utf8');
    assert.match(policy, /AKS tools available in this session/i);
  } finally {
    s.cleanup();
  }
});

test('MCP exposes skills list/search/get/draft tools', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const messages = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'skills_learn',
          arguments: {
            name: 'deploy-check',
            description: 'Use when verifying a deployment.',
            body: '1. Check the deployed health endpoint.\n2. Verify the version and rollback plan.',
          },
        },
      },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'skills_list', arguments: {} } },
    ].map((line) => JSON.stringify(line)).join('\n') + '\n';
    const result = spawnSync(process.execPath, [bin, 'mcp'], {
      cwd: s.project,
      env: s.env,
      input: messages,
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    const responses = result.stdout.trim().split('\n').map((line) => JSON.parse(line));
    const tools = responses.find((r) => r.id === 2).result.tools.map((tool) => tool.name);
    assert.ok(tools.includes('skills_list'));
    assert.ok(tools.includes('skills_search'));
    assert.ok(tools.includes('skills_get'));
    assert.ok(tools.includes('skills_learn'));
    const learned = responses.find((r) => r.id === 3).result.content[0].text;
    assert.match(learned, /draft created|draft updated/);
    assert.ok(fs.existsSync(path.join(s.aksHome, 'config/skills/drafts/deploy-check/SKILL.md')));
    const listed = responses.find((r) => r.id === 4).result.content[0].text;
    assert.equal(listed, 'No active skills found.', 'drafts must not be exposed as active skills');
  } finally {
    s.cleanup();
  }
});

test('project quality --upgrade appends missing sections with backup and project status reports details', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    s.json(['project', 'init', '--code', 'QUP']);
    const qualityFile = path.join(s.project, '.ai', 'quality.yml');
    const original = fs.readFileSync(qualityFile, 'utf8');
    const subset = `${original.split(/\n# TDD gates/)[0]}\ncustom_key: keep-me\n`;
    fs.writeFileSync(qualityFile, subset);

    const dry = s.json(['project', 'quality', '--upgrade', '--dry-run']);
    assert.equal(dry.action, 'would-update');
    assert.ok(dry.added.includes('tdd'));
    assert.ok(dry.added.includes('test'));
    assert.ok(dry.added.includes('dor'));
    assert.ok(dry.added.includes('dod'));
    assert.ok(dry.added.includes('quality_gates'));
    assert.ok(dry.added.includes('human_review_required_for'));
    assert.equal(dry.backup, null);
    assert.equal(fs.readFileSync(qualityFile, 'utf8'), subset);

    const upgraded = s.json(['project', 'quality', '--upgrade']);
    assert.equal(upgraded.action, 'updated');
    assert.ok(upgraded.backup && fs.existsSync(upgraded.backup));
    const content = fs.readFileSync(qualityFile, 'utf8');
    assert.match(content, /custom_key: keep-me/);
    assert.match(content, /^tdd:/m);
    assert.match(content, /^test:/m);
    assert.match(content, /^dor:/m);
    assert.match(content, /^dod:/m);
    assert.match(content, /^quality_gates:/m);
    assert.match(content, /^human_review_required_for:/m);
    assert.equal((content.match(/^quality_level:/gm) ?? []).length, 1, 'existing keys must not be duplicated');

    const again = s.json(['project', 'quality', '--upgrade']);
    assert.equal(again.action, 'kept');
    assert.deepEqual(again.added, []);

    const info = s.json(['project', 'info']);
    assert.equal(info.code, 'QUP');
    assert.equal(info.path, fs.realpathSync(s.project));
    assert.ok(info.quality && info.quality.exists);
    assert.ok(info.quality.missing.length === 0);
    assert.ok(info.counts && info.counts.tasks);
    assert.ok(Array.isArray(info.bindings));
    assert.ok(Array.isArray(info.duplicates));
    const status = s.json(['project', 'status']);
    assert.equal(status.id, info.id);
    assert.equal(status.code, 'QUP');
  } finally {
    s.cleanup();
  }
});

test('CLI project rebind dry-run and apply moves integration memory', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    s.json(['project', 'init', '--code', 'REB']);
    const store = createKnowledgeStore({ home: s.aksHome });
    let old;
    let target;
    let saved;
    try {
      old = store.bindProject({ serverId: 'srv', externalProjectId: 'old', name: 'Old CLI project', code: 'OLD' });
      target = store.bindProject({ serverId: 'srv', externalProjectId: 'reb', name: 'Rebound', path: s.project });
      assert.equal(target.code, 'REB');
      saved = store.remember({ projectId: old.id, agentId: 'agent-cli' }, {
        text: 'CLI rebind fact', key: 'rebind.cli',
      });
    } finally {
      store.close();
    }
    const db = new DatabaseSync(path.join(s.aksHome, 'data', 'aks.db'));
    try {
      const ts = Date.now();
      db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, tdd_required, dor, created_at, updated_at, revision)
        VALUES('OLD-1', ?, 1, 'Old CLI task', 'in_progress', '["code"]', 1, '{}', ?, ?, 1)`)
        .run(old.id, ts, ts);
    } finally { db.close(); }

    const dry = s.json(['project', 'rebind', '--server', 'srv', '--external', 'old', '--to', 'REB', '--dry-run']);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.applied, false);
    assert.deepEqual(dry.counts, { memories: 1, tasks: 1 });

    const applied = s.json(['project', 'rebind', '--server', 'srv', '--external', 'old', '--to', target.id]);
    assert.equal(applied.applied, true);
    assert.equal(applied.to, target.id);
    assert.deepEqual(applied.counts, { memories: 1, tasks: 1 });

    const reopened = createKnowledgeStore({ home: s.aksHome });
    try {
      assert.equal(reopened.resolveProject({ serverId: 'srv', externalProjectId: 'old' }).id, target.id);
      assert.equal(reopened.recall({ projectId: target.id }, { query: 'CLI rebind fact' }).items.length, 1);
      assert.equal(reopened.recall({ projectId: old.id }, { query: 'CLI rebind fact' }).items.length, 0);
      assert.equal(reopened.get({ projectId: target.id }, saved.memory.id).body, saved.memory.body);
      assert.equal(reopened.taskGet({ projectId: target.id }, { taskId: 'OLD-1' }).project_id, target.id);
      assert.equal(reopened.projectStatus({ projectId: target.id }).bindings.length, 2);
    } finally {
      reopened.close();
    }
  } finally {
    s.cleanup();
  }
});

test('BB agent definition is detected when ~/.bb exists', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-bb-agent-'));
  try {
    fs.mkdirSync(path.join(home, '.bb'), { recursive: true });
    const defs = agentDefinitions(home);
    assert.equal(defs.bb.detect[0], path.join(home, '.bb'));
    assert.ok(detectAgents({ home }).some((agent) => agent.name === 'bb'));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('project init refusal over existing docs leaves no project record', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const existingDocs = path.join(s.root, 'existing-docs');
    fs.mkdirSync(existingDocs, { recursive: true });
    fs.writeFileSync(path.join(existingDocs, 'package.json'), '{"name":"existing-docs"}');
    fs.writeFileSync(path.join(existingDocs, 'README.md'), '# Existing docs\n');
    const refused = s.run(['project', 'init', '--code', 'DOC'], { cwd: existingDocs });
    assert.notEqual(refused.status, 0);
    assert.match(`${refused.stdout}\n${refused.stderr}`, /Existing project docs found/i);
    const db = new DatabaseSync(path.join(s.aksHome, 'data', 'aks.db'));
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM projects').get().count, 0);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

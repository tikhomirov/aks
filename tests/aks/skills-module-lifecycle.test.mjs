import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { paths } from '../../src/aks/paths.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-skills-lifecycle-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'skills-lifecycle-demo' }));
  const env = {
    ...process.env,
    HOME: home,
    AKS_HOME: aksHome,
    AKS_PROJECT_ID: 'demo',
    AKS_MCP_DISABLE: '0',
    NODE_NO_WARNINGS: '1',
  };
  const cli = (args, { cwd = project, input = '' } = {}) => execFileSync(process.execPath, [bin, ...args], {
    cwd, input, encoding: 'utf8', env,
  });
  const json = (args, options) => JSON.parse(cli([...args, '--json'], options));
  const run = (args, { cwd = project } = {}) => spawnSync(process.execPath, [bin, ...args], {
    cwd, env, encoding: 'utf8',
  });
  const p = paths({ home: aksHome });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, home, aksHome, project, env, cli, json, run, p };
}

function linkTarget(link) {
  return path.resolve(path.dirname(link), fs.readlinkSync(link));
}

function dbCount(file, sql, ...params) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(sql).get(...params).count;
  } finally {
    db.close();
  }
}

test('global Skills disable detaches and restores managed agent and project links without losing data', t => {
  const s = sandbox(t);
  s.cli(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  const learned = s.json([
    'skills', 'learn', '--name', 'lifecycle-skill',
    '--description', 'Use when verifying managed skill links across module toggles',
    '--body', '1. Check that managed links disappear when the Skills module is disabled.\n2. Check that links and files return after enabling it.',
    '--active',
  ]);
  assert.equal(learned.status, 'active');
  const skillFile = learned.path;
  const skillSource = path.dirname(skillFile);
  const skillContent = fs.readFileSync(skillFile, 'utf8');
  s.json(['skills', 'router', 'off', '--agent', 'opencode']);

  const opencodeLink = path.join(s.home, '.config', 'opencode', 'skills', 'lifecycle-skill');
  const agentsLink = path.join(s.home, '.agents', 'skills', 'lifecycle-skill');
  assert.equal(fs.lstatSync(opencodeLink).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(agentsLink).isSymbolicLink(), true);
  assert.equal(linkTarget(opencodeLink), skillSource);

  s.json(['project', 'init', '--code', 'SKL', '--migrate-docs', 'none']);
  s.json([
    'project', 'skills', 'draft', '--name', 'project-skill',
    '--description', 'Use when checking project skill links.',
    '--body', '1. Keep project skill files and links safe across module toggles.\n2. Verify BB links return after enabling Skills.',
  ]);
  s.json(['project', 'skills', 'promote', 'project-skill']);
  const projectSkillFile = path.join(s.project, '.agents', 'skills', 'project-skill', 'SKILL.md');
  const projectSource = path.dirname(projectSkillFile);
  const projectBbLink = path.join(s.project, '.bb', 'skills', 'project-skill');
  assert.equal(fs.lstatSync(projectBbLink).isSymbolicLink(), true);
  assert.equal(linkTarget(projectBbLink), projectSource);

  const configBeforePreview = fs.readFileSync(s.p.configFile, 'utf8');
  const preview = s.json(['modules', 'disable', 'skills', '--global', '--dry-run']);
  assert.equal(preview.modules.skills.active, false);
  assert.equal(fs.readFileSync(s.p.configFile, 'utf8'), configBeforePreview);
  assert.equal(fs.lstatSync(opencodeLink).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(projectBbLink).isSymbolicLink(), true);

  const projectDisabled = s.json(['modules', 'disable', 'skills', '--project', 'demo']);
  assert.equal(projectDisabled.modules.skills.active, false);
  assert.equal(fs.lstatSync(opencodeLink).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(projectBbLink).isSymbolicLink(), true);
  s.json(['modules', 'reset', 'skills', '--project', 'demo']);

  const disabled = s.json(['modules', 'disable', 'skills', '--global']);
  assert.equal(disabled.modules.skills.enabled, false);
  assert.equal(disabled.modules.skills.active, false);
  assert.equal(fs.lstatSync(opencodeLink, { throwIfNoEntry: false }), undefined);
  assert.equal(fs.lstatSync(agentsLink, { throwIfNoEntry: false }), undefined);
  assert.equal(fs.lstatSync(projectBbLink, { throwIfNoEntry: false }), undefined);
  assert.equal(fs.readFileSync(skillFile, 'utf8'), skillContent);
  assert.equal(fs.existsSync(projectSkillFile), true);
  assert.equal(dbCount(s.p.memoryDb, 'SELECT COUNT(*) AS count FROM skills WHERE name = ?', 'lifecycle-skill'), 1);
  assert.equal(dbCount(s.p.memoryDb, 'SELECT COUNT(*) AS count FROM project_skills WHERE name = ?', 'project-skill'), 1);

  const enabled = s.json(['modules', 'enable', 'skills', '--global']);
  assert.equal(enabled.modules.skills.active, true);
  assert.equal(fs.lstatSync(opencodeLink).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(agentsLink).isSymbolicLink(), true);
  assert.equal(linkTarget(opencodeLink), skillSource);
  assert.equal(linkTarget(agentsLink), skillSource);
  assert.equal(fs.lstatSync(projectBbLink).isSymbolicLink(), true);
  assert.equal(linkTarget(projectBbLink), projectSource);
  assert.equal(fs.readFileSync(skillFile, 'utf8'), skillContent);
  assert.equal(dbCount(s.p.memoryDb, 'SELECT COUNT(*) AS count FROM skills WHERE name = ?', 'lifecycle-skill'), 1);

  const repeated = s.json(['modules', 'enable', 'skills', '--global']);
  assert.equal(repeated.modules.skills.active, true);
  assert.equal(linkTarget(opencodeLink), skillSource);
  assert.equal(linkTarget(projectBbLink), projectSource);

  const unrelated = s.json(['modules', 'disable', 'history', '--global']);
  assert.equal(unrelated.modules.skills.active, true);
  assert.equal(linkTarget(opencodeLink), skillSource);
  assert.equal(linkTarget(projectBbLink), projectSource);

  const routerOn = s.json(['skills', 'router', 'on', '--agent', 'opencode']);
  assert.equal(routerOn.enabled, true);
  const routerDir = path.join(s.p.skillsDir, 'router', 'skill-router');
  const routerFile = path.join(routerDir, 'SKILL.md');
  const opencodeRouterLink = path.join(s.home, '.config', 'opencode', 'skills', 'skill-router');
  assert.equal(fs.existsSync(routerFile), true);
  assert.equal(fs.lstatSync(opencodeRouterLink).isSymbolicLink(), true);
  assert.equal(linkTarget(opencodeRouterLink), routerDir);

  s.json(['modules', 'disable', 'skills', '--global']);
  assert.equal(fs.lstatSync(opencodeRouterLink, { throwIfNoEntry: false }), undefined);
  assert.equal(fs.existsSync(routerFile), true);
  assert.equal(JSON.parse(fs.readFileSync(s.p.configFile, 'utf8')).skillsRouter.enabled, true);

  s.json(['modules', 'enable', 'skills', '--global']);
  assert.equal(fs.lstatSync(opencodeRouterLink).isSymbolicLink(), true);
  assert.equal(linkTarget(opencodeRouterLink), routerDir);
  assert.equal(fs.existsSync(routerFile), true);
  assert.equal(JSON.parse(fs.readFileSync(s.p.configFile, 'utf8')).skillsRouter.enabled, true);
});

test('managed link restore skips conflicts and repeated state application is idempotent', async t => {
  const s = sandbox(t);
  s.cli(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  const learned = s.json([
    'skills', 'learn', '--name', 'conflict-skill',
    '--description', 'Use when checking managed link conflicts',
    '--body', '1. Preserve a user-owned path when it conflicts with a managed skill link.\n2. Restore only the managed links that are safe.',
    '--active',
  ]);
  const skillSource = path.dirname(learned.path);
  s.json(['skills', 'router', 'off', '--agent', 'opencode']);
  const opencodeLink = path.join(s.home, '.config', 'opencode', 'skills', 'conflict-skill');
  const agentsLink = path.join(s.home, '.agents', 'skills', 'conflict-skill');
  assert.equal(fs.lstatSync(opencodeLink).isSymbolicLink(), true);

  s.json(['modules', 'disable', 'skills', '--global']);
  assert.equal(fs.lstatSync(opencodeLink, { throwIfNoEntry: false }), undefined);
  fs.mkdirSync(opencodeLink, { recursive: true });
  const marker = path.join(opencodeLink, 'user-file.txt');
  fs.writeFileSync(marker, 'keep me\n');

  s.json(['modules', 'enable', 'skills', '--global']);
  assert.equal(fs.lstatSync(opencodeLink).isDirectory(), true);
  assert.equal(fs.lstatSync(opencodeLink).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'keep me\n');
  assert.equal(fs.lstatSync(agentsLink).isSymbolicLink(), true);
  assert.equal(linkTarget(agentsLink), skillSource);

  fs.rmSync(opencodeLink, { recursive: true, force: true });
  const { applySkillsModuleState } = await import('../../src/aks/module-lifecycle.mjs');
  applySkillsModuleState(s.p, { home: s.home });
  assert.equal(fs.lstatSync(opencodeLink).isSymbolicLink(), true);
  assert.equal(linkTarget(opencodeLink), skillSource);
  const targetBefore = fs.readlinkSync(opencodeLink);
  applySkillsModuleState(s.p, { home: s.home });
  assert.equal(fs.readlinkSync(opencodeLink), targetBefore);
  assert.equal(linkTarget(agentsLink), skillSource);
});

test('failed global lifecycle application leaves config saved and later disable or enable repairs managed links', t => {
  const s = sandbox(t);
  s.cli(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  const learned = s.json([
    'skills', 'learn', '--name', 'retry-skill',
    '--description', 'Use when checking failed lifecycle application retries',
    '--body', '1. Save the global module config even when managed link cleanup fails.\n2. Reapply lifecycle on a repeated global module command.',
    '--active',
  ]);
  const skillSource = path.dirname(learned.path);
  s.json(['skills', 'router', 'off', '--agent', 'opencode']);
  const opencodeDir = path.join(s.home, '.config', 'opencode', 'skills');
  const opencodeLink = path.join(opencodeDir, 'retry-skill');
  const agentsLink = path.join(s.home, '.agents', 'skills', 'retry-skill');
  assert.equal(fs.lstatSync(opencodeLink).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(agentsLink).isSymbolicLink(), true);

  fs.rmSync(opencodeDir, { recursive: true, force: true });
  fs.writeFileSync(opencodeDir, 'not a directory\n');
  const disableFailure = s.run(['modules', 'disable', 'skills', '--global', '--json']);
  assert.equal(disableFailure.status, 1);
  assert.match(disableFailure.stderr, /ENOTDIR|not a directory/);
  assert.equal(JSON.parse(fs.readFileSync(s.p.configFile, 'utf8')).modules.overrides.skills, false);
  assert.equal(fs.lstatSync(agentsLink).isSymbolicLink(), true);
  assert.equal(linkTarget(agentsLink), skillSource);

  fs.rmSync(opencodeDir, { force: true });
  fs.mkdirSync(opencodeDir, { recursive: true });
  const retriedDisable = s.json(['modules', 'disable', 'skills', '--global']);
  assert.equal(retriedDisable.modules.skills.active, false);
  assert.equal(fs.lstatSync(opencodeLink, { throwIfNoEntry: false }), undefined);
  assert.equal(fs.lstatSync(agentsLink, { throwIfNoEntry: false }), undefined);

  fs.rmSync(opencodeDir, { recursive: true, force: true });
  fs.writeFileSync(opencodeDir, 'not a directory\n');
  const enableFailure = s.run(['modules', 'enable', 'skills', '--global', '--json']);
  assert.equal(enableFailure.status, 1);
  assert.match(enableFailure.stderr, /ENOTDIR|not a directory/);
  assert.equal(JSON.parse(fs.readFileSync(s.p.configFile, 'utf8')).modules.overrides.skills, true);
  assert.equal(fs.lstatSync(agentsLink, { throwIfNoEntry: false }), undefined);

  fs.rmSync(opencodeDir, { force: true });
  fs.mkdirSync(opencodeDir, { recursive: true });
  const retriedEnable = s.json(['modules', 'enable', 'skills', '--global']);
  assert.equal(retriedEnable.modules.skills.active, true);
  assert.equal(fs.lstatSync(opencodeLink).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(agentsLink).isSymbolicLink(), true);
  assert.equal(linkTarget(opencodeLink), skillSource);
  assert.equal(linkTarget(agentsLink), skillSource);
});

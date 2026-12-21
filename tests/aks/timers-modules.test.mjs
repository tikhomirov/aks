import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { paths } from '../../src/aks/paths.mjs';
import { configureModules } from '../../src/aks/modules.mjs';
import { doctor } from '../../src/aks/doctor.mjs';
import {
  JOBS,
  activeJobs,
  installTimers,
  removeTimers,
  timerStatus,
  timersDir,
  unitFiles,
} from '../../src/aks/timers.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-timers-modules-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const p = paths({ home });
  const module = (...args) => configureModules(p, args, { global: true });
  const files = () => {
    const dir = timersDir(p);
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  };
  const has = (job) => files().some((name) => name === `${job}.service` || name === `${job}.timer`);
  return { home, p, module, files, has };
}

function unitNames(entries) {
  return entries.map((entry) => path.basename(entry.file)).sort();
}

test('timers legacy installs all 14 files for the 7 jobs and stays idempotent', t => {
  const s = sandbox(t);
  assert.deepEqual(
    JOBS.map((job) => [job.name, job.module ?? 'core']),
    [
      ['aks-capture', 'history'],
      ['aks-reflect', 'memory'],
      ['aks-maintain', 'memory'],
      ['aks-curator', 'skills'],
      ['aks-backup', 'core'],
      ['aks-doctor', 'core'],
      ['aks-tracker-sync', 'integrations'],
    ],
  );
  assert.equal(activeJobs(s.p).length, 7);
  assert.equal(unitFiles(s.p).length, 14);

  const first = installTimers(s.p);
  assert.equal(first.files.length, 14);
  assert.equal(first.files.filter((entry) => entry.action === 'created').length, 14);
  assert.equal(s.files().length, 14);
  assert.equal(timerStatus(s.p).filter((entry) => entry.service && entry.timer).length, 7);

  const second = installTimers(s.p);
  assert.equal(second.files.length, 14);
  assert.equal(second.files.filter((entry) => entry.action === 'kept').length, 14);
  assert.equal(s.files().length, 14);
});

test('disabled skills removes curator units, repeated install is idempotent and enable restores them', t => {
  const s = sandbox(t);
  installTimers(s.p);
  assert.equal(s.has('aks-curator'), true);

  s.module('disable', 'skills');
  const disabled = installTimers(s.p);
  assert.equal(s.has('aks-curator'), false);
  assert.equal(s.files().length, 12);
  assert.deepEqual(
    disabled.files.filter((entry) => entry.action === 'removed').map((entry) => path.basename(entry.file)).sort(),
    ['aks-curator.service', 'aks-curator.timer'],
  );
  assert.equal(disabled.files.filter((entry) => entry.action === 'kept').length, 12);
  for (const job of ['aks-capture', 'aks-reflect', 'aks-maintain', 'aks-backup', 'aks-doctor', 'aks-tracker-sync']) {
    assert.equal(s.has(job), true, `${job} stays installed`);
  }

  const repeated = installTimers(s.p);
  assert.equal(repeated.files.length, 12);
  assert.equal(repeated.files.filter((entry) => entry.action === 'kept').length, 12);
  assert.equal(repeated.files.some((entry) => entry.action === 'removed'), false);
  assert.equal(s.files().length, 12);

  s.module('enable', 'skills');
  const enabled = installTimers(s.p);
  assert.equal(s.has('aks-curator'), true);
  assert.equal(s.files().length, 14);
  assert.deepEqual(
    enabled.files.filter((entry) => entry.action === 'created').map((entry) => path.basename(entry.file)).sort(),
    ['aks-curator.service', 'aks-curator.timer'],
  );
  assert.equal(enabled.files.filter((entry) => entry.action === 'kept').length, 12);
});

test('disabled integrations removes tracker sync while capture, backup and doctor remain', t => {
  const s = sandbox(t);
  installTimers(s.p);
  s.module('disable', 'integrations');
  const result = installTimers(s.p);
  assert.equal(s.has('aks-tracker-sync'), false);
  assert.equal(s.files().length, 12);
  for (const job of ['aks-capture', 'aks-reflect', 'aks-maintain', 'aks-curator', 'aks-backup', 'aks-doctor']) {
    assert.equal(s.has(job), true, `${job} stays installed`);
  }
  assert.deepEqual(
    result.files.filter((entry) => entry.action === 'removed').map((entry) => path.basename(entry.file)).sort(),
    ['aks-tracker-sync.service', 'aks-tracker-sync.timer'],
  );
});

test('disabled history removes capture and disabled memory removes reflect and maintain', t => {
  const history = sandbox(t);
  installTimers(history.p);
  history.module('disable', 'history');
  installTimers(history.p);
  assert.equal(history.has('aks-capture'), false);
  assert.equal(history.files().length, 12);
  assert.equal(history.has('aks-reflect'), true);
  assert.equal(history.has('aks-maintain'), true);

  const memory = sandbox(t);
  installTimers(memory.p);
  memory.module('disable', 'memory');
  installTimers(memory.p);
  assert.equal(memory.has('aks-reflect'), false);
  assert.equal(memory.has('aks-maintain'), false);
  assert.equal(memory.files().length, 10);
  for (const job of ['aks-capture', 'aks-curator', 'aks-backup', 'aks-doctor', 'aks-tracker-sync']) {
    assert.equal(memory.has(job), true, `${job} stays installed`);
  }
});

test('Minimal profile installs only memory jobs and core operations', t => {
  const s = sandbox(t);
  s.module('profile', 'Minimal');
  assert.deepEqual(
    activeJobs(s.p).map((job) => job.name),
    ['aks-reflect', 'aks-maintain', 'aks-backup', 'aks-doctor'],
  );
  const result = installTimers(s.p);
  assert.equal(result.files.length, 8);
  assert.deepEqual(s.files(), [
    'aks-backup.service', 'aks-backup.timer',
    'aks-doctor.service', 'aks-doctor.timer',
    'aks-maintain.service', 'aks-maintain.timer',
    'aks-reflect.service', 'aks-reflect.timer',
  ]);
  for (const job of ['aks-curator', 'aks-tracker-sync', 'aks-capture']) {
    assert.equal(s.has(job), false, `${job} must not be installed`);
  }
  assert.deepEqual(
    unitNames(unitFiles(s.p)),
    s.files(),
  );
});

test('project module overrides do not change global timer installation', t => {
  const s = sandbox(t);
  configureModules(s.p, ['disable', 'skills'], { project: 'demo' });
  assert.equal(installTimers(s.p).files.length, 14);
  assert.equal(s.has('aks-curator'), true);
});

test('dry-run reports writes and removals without touching files', t => {
  const fresh = sandbox(t);
  const preview = installTimers(fresh.p, { dryRun: true });
  assert.equal(preview.files.length, 14);
  assert.equal(preview.files.every((entry) => entry.action === 'would-write'), true);
  assert.equal(fs.existsSync(timersDir(fresh.p)), false);

  const existing = sandbox(t);
  installTimers(existing.p);
  const before = existing.files();
  existing.module('disable', 'skills');
  const dry = installTimers(existing.p, { dryRun: true });
  assert.deepEqual(existing.files(), before);
  assert.equal(existing.has('aks-curator'), true);
  assert.deepEqual(
    dry.files.filter((entry) => entry.action === 'would-remove').map((entry) => path.basename(entry.file)).sort(),
    ['aks-curator.service', 'aks-curator.timer'],
  );
  assert.equal(dry.files.filter((entry) => entry.action === 'would-write').length, 12);
  assert.equal(typeof dry.dir, 'string');
  assert.equal(typeof dry.enabled, 'boolean');
  assert.equal(typeof dry.fallback, 'boolean');

  installTimers(existing.p);
  assert.equal(existing.has('aks-curator'), false);
  existing.module('enable', 'skills');
  const restoreDry = installTimers(existing.p, { dryRun: true });
  assert.equal(existing.has('aks-curator'), false);
  assert.equal(existing.files().length, 12);
  assert.equal(restoreDry.files.filter((entry) => entry.action === 'would-write').length, 14);
});

test('doctor checks timer installation only for active modules', t => {
  const s = sandbox(t);
  installTimers(s.p);
  s.module('disable', 'skills');
  installTimers(s.p);
  const check = doctor(s.p).checks.find((entry) => entry.name === 'timers');
  assert.equal(check.status, 'ok');
  assert.equal(check.detail, '6/6 installed');
});

test('removeTimers still removes every known job unit file', t => {
  const s = sandbox(t);
  installTimers(s.p);
  s.module('disable', 'skills');
  installTimers(s.p);
  fs.writeFileSync(path.join(timersDir(s.p), 'aks-curator.service'), 'stale');
  fs.writeFileSync(path.join(timersDir(s.p), 'aks-curator.timer'), 'stale');
  assert.equal(s.files().length, 14);
  const removed = removeTimers(s.p);
  assert.equal(removed.length, 14);
  assert.equal(s.files().length, 0);
});

test('init --no-timers leaves timers absent and unaffected', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-init-no-timers-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'timer-gating-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome, NODE_NO_WARNINGS: '1' };
  delete env.AKS_PROJECT_ID;
  delete env.AKS_MCP_DISABLE;
  const result = JSON.parse(execFileSync(process.execPath, [
    bin, 'init', '--yes', '--no-import', '--no-skills', '--no-timers', '--json',
  ], { cwd: project, env, encoding: 'utf8' }));
  assert.equal(result.ok, true);
  assert.equal(result.timers, null);
  assert.equal(fs.existsSync(path.join(aksHome, 'systemd')), false);
});

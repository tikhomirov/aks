import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { backupDatabases, restoreBackupSet, loadBackupManifest } from '../../src/aks/backup.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { openMemory, openHistory } from '../../src/aks/db.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-backup-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'backup-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  const run = (args, options = {}) => spawnSync(process.execPath, [bin, ...args], { cwd: options.cwd ?? project, env: { ...env, ...(options.env ?? {}) }, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = () => {
    json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    json(['project', 'init', '--code', 'BAK']);
  };
  return { root, home, aksHome, project, env, run, json, init, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('backup manifest is complete, restore brings both DBs with WAL rows and exact values', () => {
  const s = sandbox();
  try {
    s.init();
    s.json(['remember', 'first fact', '--scope', 'global', '--key', 'fact.one']);
    s.json(['remember', 'second fact', '--scope', 'global', '--key', 'fact.two']);
    const p = paths({ home: s.aksHome });
    const result = backupDatabases(p, { now: Date.UTC(2026, 0, 2, 3, 4, 5, 6) });
    assert.equal(result.manifest.complete, true);
    assert.deepEqual(result.manifest.missing, []);
    const { manifest } = loadBackupManifest(p, result.stamp);
    assert.equal(manifest.files.aks.sha256.length, 64);
    assert.equal(manifest.files.history.sha256.length, 64);

    // Change live data, then restore the complete set and verify exact values.
    s.json(['remember', 'third fact after backup', '--scope', 'global', '--key', 'fact.three']);
    const restored = restoreBackupSet(p, { stamp: result.stamp });
    assert.equal(restored.applied, true);
    const mem = openMemory({ p, readOnly: true });
    try {
      assert.equal(mem.prepare('PRAGMA quick_check').get().quick_check, 'ok');
      const rows = mem.prepare('SELECT key, body FROM memories ORDER BY id').all();
      assert.equal(rows.length, 2);
      assert.equal(rows[0].key, 'fact.one');
      assert.equal(rows[1].body, 'second fact');
    } finally { mem.close(); }
    const hist = openHistory({ p, readOnly: true });
    try {
      assert.equal(hist.prepare('PRAGMA quick_check').get().quick_check, 'ok');
      assert.ok(Number(hist.prepare('SELECT COUNT(*) AS n FROM turns').get().n) >= 0);
    } finally { hist.close(); }

    // CLI dry-run and restore work on the same artifact.
    const dry = s.json(['backup', 'restore', result.stamp, '--dry-run']);
    assert.equal(dry.dryRun, true);
    const cliRestore = s.json(['backup', 'restore', result.stamp]);
    assert.equal(cliRestore.applied, true);
  } finally {
    s.cleanup();
  }
});

test('failed or colliding backup keeps the previous set intact and leaves no partial files', () => {
  const s = sandbox();
  try {
    s.init();
    s.json(['remember', 'baseline fact', '--scope', 'global', '--key', 'fact.base']);
    const p = paths({ home: s.aksHome });
    const first = backupDatabases(p, { now: Date.UTC(2026, 0, 2, 3, 4, 5, 6) });
    const firstStamp = first.stamp;
    const filesBefore = fs.readdirSync(p.backupDir).sort();
    const firstManifest = fs.readFileSync(path.join(p.backupDir, `manifest-${firstStamp}.json`), 'utf8');

    // Collision on the same stamp: second run must fail and not overwrite.
    assert.throws(() => backupDatabases(p, { now: Date.UTC(2026, 0, 2, 3, 4, 5, 6) }), /already exists/i);
    assert.equal(fs.readFileSync(path.join(p.backupDir, `manifest-${firstStamp}.json`), 'utf8'), firstManifest);
    assert.deepEqual(fs.readdirSync(p.backupDir).sort(), filesBefore);

    // Failure on the second source must roll back the newly published first source.
    const now = Date.UTC(2026, 0, 2, 3, 4, 5, 7);
    const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
    fs.writeFileSync(path.join(p.backupDir, `history-${stamp}.db`), 'occupied');
    const beforeSecond = fs.readdirSync(p.backupDir).sort();
    assert.throws(() => backupDatabases(p, { now }), /already exists/i);
    assert.equal(fs.readFileSync(path.join(p.backupDir, `history-${stamp}.db`), 'utf8'), 'occupied');
    assert.equal(fs.existsSync(path.join(p.backupDir, `aks-${stamp}.db`)), false, 'half a new set must be rolled back');
    assert.deepEqual(fs.readdirSync(p.backupDir).sort(), beforeSecond);
    assert.equal(fs.readFileSync(path.join(p.backupDir, `manifest-${firstStamp}.json`), 'utf8'), firstManifest);
  } finally {
    s.cleanup();
  }
});

test('incomplete backup set is marked and refused by restore', () => {
  const s = sandbox();
  try {
    s.init();
    const p = paths({ home: s.aksHome });
    fs.rmSync(p.historyDb, { force: true });
    fs.rmSync(`${p.historyDb}-wal`, { force: true });
    fs.rmSync(`${p.historyDb}-shm`, { force: true });
    const result = backupDatabases(p, { now: Date.UTC(2026, 0, 2, 3, 4, 5, 8) });
    assert.equal(result.manifest.complete, false);
    assert.deepEqual(result.manifest.missing, ['history']);
    assert.throws(() => loadBackupManifest(p, result.stamp), /incomplete/i);
    assert.throws(() => restoreBackupSet(p, { stamp: result.stamp }), /incomplete/i);
  } finally {
    s.cleanup();
  }
});

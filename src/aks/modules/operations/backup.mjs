import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { paths } from '../../paths.mjs';
import { openHistory, openMemory } from '../../db.mjs';
import { escapeSqlString, now as nowMs, writeFileAtomic } from '../../util.mjs';

const SOURCES = [
  { name: 'aks', fileKey: 'memoryDb', open: (p) => openMemory({ p }) },
  { name: 'history', fileKey: 'historyDb', open: (p) => openHistory({ p }) },
];

function normalizeKeep(keep) {
  const value = Number(keep);
  if (!Number.isInteger(value) || value < 1) throw new Error('keep must be a positive integer');
  return value;
}

function digestFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function verifySqlite(file) {
  const check = new DatabaseSync(file, { readOnly: true });
  try {
    const result = check.prepare('PRAGMA quick_check').get().quick_check;
    if (result !== 'ok') throw new Error(`integrity check: ${result}`);
  } finally {
    check.close();
  }
}

function publishNoOverwrite(tmp, target) {
  try {
    fs.linkSync(tmp, target);
  } catch (error) {
    if (error?.code === 'EEXIST') throw new Error(`Backup target already exists: ${target}`);
    throw error;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function writeJsonNoOverwrite(target, value) {
  const tmp = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  try {
    publishNoOverwrite(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function backupDatabases(p = paths(), { dryRun = false, keep = 14, now = Date.now() } = {}) {
  const limit = normalizeKeep(keep);
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  if (!dryRun) fs.mkdirSync(p.backupDir, { recursive: true, mode: 0o700 });
  const report = [];
  const created = [];
  const files = {};
  const missing = [];
  try {
    for (const source of SOURCES) {
      const file = p[source.fileKey];
      if (!fs.existsSync(file)) {
        missing.push(source.name);
        report.push({ file, action: 'skipped', reason: 'not found' });
        continue;
      }
      const target = path.join(p.backupDir, `${source.name}-${stamp}.db`);
      if (dryRun) {
        report.push({ file: target, action: 'would-backup', source: file });
        continue;
      }
      if (fs.existsSync(target)) throw new Error(`Backup target already exists: ${target}`);
      const tmp = path.join(p.backupDir, `.${source.name}-${stamp}-${process.pid}-${crypto.randomUUID()}.tmp`);
      try {
        const db = source.open(p);
        try {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
          db.exec(`VACUUM INTO '${escapeSqlString(tmp)}'`);
        } finally {
          db.close();
        }
        fs.chmodSync(tmp, 0o600);
        verifySqlite(tmp);
        const sha256 = digestFile(tmp);
        publishNoOverwrite(tmp, target);
        created.push(target);
        const size = fs.statSync(target).size;
        files[source.name] = { file: path.basename(target), size, sha256 };
        report.push({ file: target, action: 'created', size, sha256 });
      } catch (error) {
        fs.rmSync(tmp, { force: true });
        throw new Error(`Backup of ${source.name} failed: ${error.message}`);
      }
    }

    let manifest = null;
    if (!dryRun) {
      const complete = missing.length === 0 && SOURCES.every((source) => Boolean(files[source.name]));
      const manifestFile = path.join(p.backupDir, `manifest-${stamp}.json`);
      manifest = {
        version: 1,
        stamp,
        createdAt: now,
        complete,
        missing,
        files,
        node: process.versions.node,
      };
      writeJsonNoOverwrite(manifestFile, manifest);
    } else {
      // Dry-run keeps the same report shape as the original DB-only report;
      // the manifest path is returned in the manifest summary below.
    }

    const removed = [];
    if (!dryRun && fs.existsSync(p.backupDir)) {
      const manifests = fs.readdirSync(p.backupDir)
        .filter((name) => /^manifest-.*\.json$/.test(name))
        .sort()
        .reverse();
      for (const name of manifests.slice(limit)) {
        const full = path.join(p.backupDir, name);
        let parsed = null;
        try { parsed = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { parsed = null; }
        if (!parsed?.complete) continue; // never rotate an incomplete or unreadable set automatically
        for (const entry of Object.values(parsed.files ?? {})) {
          if (!entry?.file) continue;
          const file = path.join(p.backupDir, path.basename(entry.file));
          if (fs.existsSync(file)) {
            fs.unlinkSync(file);
            removed.push(path.basename(file));
          }
        }
        fs.unlinkSync(full);
        removed.push(name);
      }
    }
    return { dryRun, stamp, report, removed, manifest: manifest ? { stamp, complete: manifest.complete, missing } : null };
  } catch (error) {
    // A failed backup must not leave half of a new set behind.
    for (const file of created) {
      try { fs.unlinkSync(file); } catch { /* best effort */ }
    }
    throw error;
  }
}

export function loadBackupManifest(p, stamp) {
  const file = path.join(p.backupDir, `manifest-${stamp}.json`);
  if (!fs.existsSync(file)) throw new Error(`Backup manifest not found: ${stamp}`);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Backup manifest is unreadable: ${error.message}`);
  }
  if (!manifest || manifest.complete !== true) {
    throw new Error(`Backup set ${stamp} is incomplete${manifest?.missing?.length ? ` (missing: ${manifest.missing.join(', ')})` : ''}`);
  }
  for (const source of SOURCES) {
    const entry = manifest.files?.[source.name];
    if (!entry?.file) throw new Error(`Backup set ${stamp} is incomplete: missing ${source.name}`);
    const file = path.join(p.backupDir, path.basename(entry.file));
    if (!fs.existsSync(file)) throw new Error(`Backup file missing: ${entry.file}`);
    if (entry.sha256 && digestFile(file) !== entry.sha256) throw new Error(`Backup digest mismatch: ${entry.file}`);
    verifySqlite(file);
  }
  return { manifest, file };
}

export function restoreBackupSet(p = paths(), { stamp, dryRun = false } = {}) {
  if (!stamp) throw new Error('Backup stamp is required');
  const { manifest } = loadBackupManifest(p, stamp);
  if (!fs.existsSync(p.dataDir)) fs.mkdirSync(p.dataDir, { recursive: true, mode: 0o700 });
  const plan = SOURCES.map((source) => {
    const entry = manifest.files[source.name];
    return {
      name: source.name,
      source: path.join(p.backupDir, path.basename(entry.file)),
      target: p[source.fileKey],
      sha256: entry.sha256,
    };
  });
  if (dryRun) return { dryRun: true, stamp, applied: false, files: plan };
  const journalFile = path.join(p.dataDir, `restore-${stamp}.json`);
  writeFileAtomic(journalFile, `${JSON.stringify({ stamp, status: 'pending', files: plan.map((item) => ({ name: item.name, target: item.target })), startedAt: nowMs() }, null, 2)}\n`);
  const staged = [];
  try {
    for (const item of plan) {
      const tmp = path.join(p.dataDir, `.restore-${item.name}-${process.pid}-${crypto.randomUUID()}.tmp`);
      fs.copyFileSync(item.source, tmp);
      fs.chmodSync(tmp, 0o600);
      verifySqlite(tmp);
      staged.push({ ...item, tmp });
    }
    for (const item of staged) {
      for (const suffix of ['-wal', '-shm']) fs.rmSync(`${item.target}${suffix}`, { force: true });
      fs.renameSync(item.tmp, item.target);
      fs.chmodSync(item.target, 0o600);
    }
    writeFileAtomic(journalFile, `${JSON.stringify({ stamp, status: 'complete', files: plan.map((item) => ({ name: item.name, target: item.target })), finishedAt: nowMs() }, null, 2)}\n`);
    return { dryRun: false, stamp, applied: true, files: plan };
  } catch (error) {
    for (const item of staged) fs.rmSync(item.tmp, { force: true });
    writeFileAtomic(journalFile, `${JSON.stringify({ stamp, status: 'failed', error: error.message, files: plan.map((item) => ({ name: item.name, target: item.target })), failedAt: nowMs() }, null, 2)}\n`);
    throw error;
  }
}

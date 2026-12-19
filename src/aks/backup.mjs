import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { paths } from './paths.mjs';
import { openHistory, openMemory } from './db.mjs';
import { escapeSqlString } from './util.mjs';

function normalizeKeep(keep) {
  const value = Number(keep);
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 14;
}

export function backupDatabases(p = paths(), { dryRun = false, keep = 14, now = Date.now() } = {}) {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  if (!dryRun) fs.mkdirSync(p.backupDir, { recursive: true, mode: 0o700 });
  const limit = normalizeKeep(keep);
  const report = [];
  const sources = [
    { name: 'aks', file: p.memoryDb, open: () => openMemory({ p }) },
    { name: 'history', file: p.historyDb, open: () => openHistory({ p }) },
  ];
  for (const source of sources) {
    if (!fs.existsSync(source.file)) {
      report.push({ file: source.file, action: 'skipped', reason: 'not found' });
      continue;
    }
    const target = path.join(p.backupDir, `${source.name}-${stamp}.db`);
    if (dryRun) {
      report.push({ file: target, action: 'would-backup', source: source.file });
      continue;
    }
    if (fs.existsSync(target)) throw new Error(`Backup target already exists: ${target}`);
    const tmp = path.join(p.backupDir, `.${source.name}-${stamp}-${process.pid}.tmp`);
    fs.rmSync(tmp, { force: true });
    const db = source.open();
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      db.exec(`VACUUM INTO '${escapeSqlString(tmp)}'`);
    } catch (error) {
      fs.rmSync(tmp, { force: true });
      throw new Error(`Backup of ${source.name} failed: ${error.message}`);
    } finally {
      db.close();
    }
    try {
      const check = new DatabaseSync(tmp, { readOnly: true });
      try {
        const result = check.prepare('PRAGMA quick_check').get().quick_check;
        if (result !== 'ok') throw new Error(`integrity check: ${result}`);
      } finally {
        check.close();
      }
      fs.renameSync(tmp, target);
      fs.chmodSync(target, 0o600);
    } catch (error) {
      fs.rmSync(tmp, { force: true });
      throw new Error(`Backup of ${source.name} failed: ${error.message}`);
    }
    const size = fs.statSync(target).size;
    report.push({ file: target, action: 'created', size });
  }

  const removed = [];
  if (!dryRun && fs.existsSync(p.backupDir)) {
    for (const prefix of ['aks-', 'history-']) {
      const files = fs.readdirSync(p.backupDir)
        .filter((name) => name.startsWith(prefix) && name.endsWith('.db'))
        .sort()
        .reverse();
      for (const name of files.slice(limit)) {
        fs.unlinkSync(path.join(p.backupDir, name));
        removed.push(name);
      }
    }
  }
  return { dryRun, stamp, report, removed };
}

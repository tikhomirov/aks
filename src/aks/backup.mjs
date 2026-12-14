import fs from 'node:fs';
import path from 'node:path';
import { paths } from './paths.mjs';
import { openHistory, openMemory } from './db.mjs';

export function backupDatabases(p = paths(), { dryRun = false, keep = 14, now = Date.now() } = {}) {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  if (!dryRun) fs.mkdirSync(p.backupDir, { recursive: true, mode: 0o700 });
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
    const db = source.open();
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      const escaped = target.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escaped}'`);
    } catch {
      fs.copyFileSync(source.file, target);
    } finally {
      db.close();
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
      for (const name of files.slice(keep)) {
        fs.unlinkSync(path.join(p.backupDir, name));
        removed.push(name);
      }
    }
  }
  return { dryRun, stamp, report, removed };
}

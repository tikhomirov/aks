import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { paths } from '../../paths.mjs';
import { resolveModules } from '../../modules.mjs';
import { readStoredConfig } from '../../db.mjs';

const binPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../bin/aks');

export const TRACKER_SYNC_INTERVAL_MINUTES = 15;

export const JOBS = [
  { name: 'aks-capture', module: 'history', command: 'ingest --all', calendar: '*-*-* *:05,20,35,50:00', cron: '5,20,35,50 * * * *', description: 'AKS: pick up new agent sessions' },
  { name: 'aks-reflect', module: 'memory', command: 'reflect', calendar: '*-*-* 03:10:00', cron: '10 3 * * *', description: 'AKS: extract memory candidates' },
  { name: 'aks-maintain', module: 'memory', command: 'maintain', calendar: '*-*-* 04:10:00', cron: '10 4 * * *', description: 'AKS: dedup, decay, quotas, reindex' },
  { name: 'aks-curator', module: 'skills', command: 'skills curate', calendar: 'Sun *-*-* 05:10:00', cron: '10 5 * * 0', description: 'AKS: skills curator' },
  { name: 'aks-backup', module: null, command: 'backup', calendar: '*-*-* 02:20:00', cron: '20 2 * * *', description: 'AKS: database backup' },
  { name: 'aks-doctor', module: null, command: 'doctor --quiet', calendar: 'Mon *-*-* 06:10:00', cron: '10 6 * * 1', description: 'AKS: state check' },
  {
    name: 'aks-tracker-sync',
    module: 'integrations',
    command: 'tracker sync --direction both --drain-jobs --limit 20 --budget-ms 5000 --quiet',
    calendar: `*-*-* *:00/${TRACKER_SYNC_INTERVAL_MINUTES}:00`,
    cron: `*/${TRACKER_SYNC_INTERVAL_MINUTES} * * * *`,
    description: 'AKS: drain queued tracker sync jobs, push pending operations and pull',
  },
];

export function timersDir(p = paths()) {
  if (p.override) return path.join(p.override, 'systemd');
  return path.join(os.homedir(), '.config/systemd/user');
}

export function activeJobs(p = paths()) {
  const states = resolveModules(readStoredConfig(p).modules).modules;
  return JOBS.filter((job) => !job.module || states[job.module]?.active === true);
}

export function unitFiles(p = paths(), { jobs = activeJobs(p) } = {}) {
  const dir = timersDir(p);
  const files = [];
  for (const job of jobs) {
    files.push({
      job: job.name,
      file: path.join(dir, `${job.name}.service`),
      content: `[Unit]
Description=${job.description}
After=default.target

[Service]
Type=oneshot
ExecStart=${JSON.stringify(process.execPath)} ${JSON.stringify(binPath)} ${job.command}
Environment=AKS_NO_PROGRESS=1
Nice=10
`,
    });
    files.push({
      job: job.name,
      file: path.join(dir, `${job.name}.timer`),
      content: `[Unit]
Description=${job.description} (timer)

[Timer]
OnCalendar=${job.calendar}
Persistent=true
RandomizedDelaySec=120

[Install]
WantedBy=timers.target
`,
    });
  }
  return files;
}

export function installTimers(p = paths(), { dryRun = false, systemctl = true } = {}) {
  const active = activeJobs(p);
  const activeNames = new Set(active.map((job) => job.name));
  const inactive = JOBS.filter((job) => !activeNames.has(job.name));
  const files = unitFiles(p, { jobs: active });
  const dir = timersDir(p);
  if (!dryRun) fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  const report = [];
  for (const entry of files) {
    const exists = fs.existsSync(entry.file);
    const changed = !exists || fs.readFileSync(entry.file, 'utf8') !== entry.content;
    if (!dryRun && changed) fs.writeFileSync(entry.file, entry.content, { mode: 0o644 });
    report.push({ file: entry.file, action: dryRun ? 'would-write' : changed ? (exists ? 'updated' : 'created') : 'kept' });
  }

  const canSystemctl = systemctl && !p.override && hasSystemd();
  if (!dryRun && canSystemctl && inactive.length) {
    spawnSync('systemctl', ['--user', 'disable', '--now', ...inactive.map((job) => `${job.name}.timer`)], { encoding: 'utf8' });
  }
  for (const job of inactive) {
    for (const ext of ['service', 'timer']) {
      const file = path.join(dir, `${job.name}.${ext}`);
      if (!fs.existsSync(file)) continue;
      if (!dryRun) fs.unlinkSync(file);
      report.push({ file, action: dryRun ? 'would-remove' : 'removed' });
    }
  }

  let enabled = false;
  if (!dryRun && canSystemctl) {
    const reload = spawnSync('systemctl', ['--user', 'daemon-reload'], { encoding: 'utf8' });
    if (reload.status === 0) {
      const timers = active.map((job) => `${job.name}.timer`);
      const enable = spawnSync('systemctl', ['--user', 'enable', '--now', ...timers], { encoding: 'utf8' });
      enabled = enable.status === 0;
      if (!enabled) {
        report.push({ file: 'systemctl', action: 'error', note: (enable.stderr || '').trim().slice(0, 400) });
      }
    } else {
      report.push({ file: 'systemctl', action: 'error', note: (reload.stderr || '').trim().slice(0, 400) });
    }
  }
  if (!dryRun && !canSystemctl && !p.override) {
    const cron = installCronFallback(p, { dryRun, jobs: active });
    report.push(...cron);
  }
  return { dir, enabled, files: report, fallback: !canSystemctl };
}

export function hasSystemd() {
  const result = spawnSync('systemctl', ['--user', 'is-system-running'], { encoding: 'utf8' });
  return result.status === 0 || /degraded|running|starting/.test(result.stdout ?? '');
}

const CRON_START = '# aks:managed:start';
const CRON_END = '# aks:managed:end';

export function installCronFallback(p = paths(), { dryRun = false, jobs = activeJobs(p) } = {}) {
  const current = spawnSync('crontab', ['-l'], { encoding: 'utf8' });
  if (current.error || (current.status !== 0 && !/no crontab/i.test(current.stderr ?? ''))) {
    return [{ file: 'cron', action: 'skipped', note: 'crontab unavailable; run aks manually or set up systemd' }];
  }
  const lines = [];
  for (const job of jobs) {
    lines.push(`${job.cron} ${process.execPath} ${binPath} ${job.command} >/dev/null 2>&1`);
  }
  const block = `${CRON_START}\n${lines.join('\n')}\n${CRON_END}`;
  const existing = current.stdout ?? '';
  const start = existing.indexOf(CRON_START);
  const end = existing.indexOf(CRON_END);
  const next = start >= 0 && end > start
    ? `${existing.slice(0, start)}${block}${existing.slice(end + CRON_END.length)}`
    : `${existing.trimEnd()}\n${block}\n`;
  const normalized = `${next.replace(/^\n+/, '').trimEnd()}\n`;
  if (dryRun) return [{ file: 'cron', action: 'would-update' }];
  const write = spawnSync('crontab', ['-'], { input: normalized, encoding: 'utf8' });
  return [{
    file: 'cron',
    action: write.status === 0 ? 'updated' : 'error',
    note: write.status === 0 ? undefined : (write.stderr || '').trim().slice(0, 300),
  }];
}

export function removeTimers(p = paths(), { dryRun = false } = {}) {
  const dir = timersDir(p);
  const removed = [];
  for (const job of JOBS) {
    for (const ext of ['service', 'timer']) {
      const file = path.join(dir, `${job.name}.${ext}`);
      if (!fs.existsSync(file)) continue;
      if (!dryRun) fs.unlinkSync(file);
      removed.push(file);
    }
  }
  if (!dryRun && !p.override && hasSystemd()) {
    spawnSync('systemctl', ['--user', 'disable', '--now', ...JOBS.map((job) => `${job.name}.timer`)], { encoding: 'utf8' });
    spawnSync('systemctl', ['--user', 'daemon-reload'], { encoding: 'utf8' });
  }
  return removed;
}

export function timerStatus(p = paths()) {
  const dir = timersDir(p);
  return JOBS.map((job) => ({
    name: job.name,
    service: fs.existsSync(path.join(dir, `${job.name}.service`)),
    timer: fs.existsSync(path.join(dir, `${job.name}.timer`)),
    calendar: job.calendar,
    command: `aks ${job.command}`,
  }));
}

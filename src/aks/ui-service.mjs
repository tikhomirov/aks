import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { paths } from './paths.mjs';

const binPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../bin/aks');
const SERVICE = 'aks-ui';
const TASK_NAME = 'AKS-UI';

function isLinux() { return process.platform === 'linux'; }
function isWindows() { return process.platform === 'win32'; }

function systemdDir(p = paths()) {
  if (p.override) return path.join(p.override, 'systemd');
  return path.join(os.homedir(), '.config/systemd/user');
}

function stateFile(p = paths()) {
  return path.join(p.configDir || path.dirname(p.config), 'ui-service.json');
}

function readState(p) {
  try { return JSON.parse(fs.readFileSync(stateFile(p), 'utf8')); } catch { return null; }
}
function writeState(p, state) {
  const file = stateFile(p);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
}
function removeState(p) {
  try { fs.unlinkSync(stateFile(p)); } catch {}
}

function hasSystemd() {
  if (!isLinux()) return false;
  const r = spawnSync('systemctl', ['--user', '--version'], { encoding: 'utf8' });
  return r.status === 0;
}

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', ...opts });
}

function ensureLoopbackHost(host) {
  const h = String(host || '127.0.0.1').trim().toLowerCase();
  const ok = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(h);
  if (!ok) throw new Error(`aks ui binds to localhost only (127.0.0.1, localhost, or ::1); got ${host}`);
  return String(host || '127.0.0.1').trim();
}

function normalizePort(port) {
  const n = port === undefined || port === null || port === '' ? 8788 : Number(port);
  if (!Number.isFinite(n) || n <= 0 || n > 65535) throw new Error(`Invalid port: ${port}`);
  return n;
}

export function uiServiceSpec({ host = '127.0.0.1', port = 8788 } = {}, p = paths()) {
  host = ensureLoopbackHost(host);
  port = normalizePort(port);
  const exec = `${JSON.stringify(process.execPath)} ${JSON.stringify(binPath)} ui start --host ${JSON.stringify(host)} --port ${String(port)}`;
  return { host, port, exec, url: `http://${host.includes(':') ? `[${host}]` : host}:${port}` };
}

function linuxUnitContent(spec) {
  return `[Unit]
Description=AKS Admin UI
After=network.target

[Service]
Type=simple
ExecStart=${spec.exec}
Restart=on-failure
RestartSec=2
Environment=NODE_ENV=production
Environment=AKS_NO_PROGRESS=1

[Install]
WantedBy=default.target
`;
}

export function installUiService(p = paths(), opts = {}) {
  const spec = uiServiceSpec(opts, p);
  const dryRun = opts.dryRun === true;
  if (isLinux()) {
    const dir = systemdDir(p);
    const file = path.join(dir, `${SERVICE}.service`);
    const content = linuxUnitContent(spec);
    const exists = fs.existsSync(file);
    const changed = !exists || fs.readFileSync(file, 'utf8') !== content;
    const report = [];
    if (!dryRun) fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
    if (!dryRun && changed) fs.writeFileSync(file, content, { mode: 0o644 });
    report.push({ file, action: dryRun ? 'would-write' : changed ? (exists ? 'updated' : 'created') : 'kept' });

    const canSystemctl = !p.override && hasSystemd();
    let enabled = false;
    if (!dryRun && canSystemctl) {
      const reload = run('systemctl', ['--user', 'daemon-reload']);
      if (reload.status === 0) {
        const enable = run('systemctl', ['--user', 'enable', '--now', `${SERVICE}.service`]);
        enabled = enable.status === 0;
        report.push({ file: 'systemctl', action: enabled ? 'enabled' : 'error', note: enabled ? '' : (enable.stderr || enable.stdout || '').trim().slice(0, 400) });
      } else {
        report.push({ file: 'systemctl', action: 'error', note: (reload.stderr || reload.stdout || '').trim().slice(0, 400) });
      }
    } else if (!canSystemctl) {
      report.push({ file: 'systemctl', action: dryRun ? 'would-skip' : 'skipped', note: 'systemctl --user unavailable' });
    }
    if (!dryRun) writeState(p, { platform: 'linux', host: spec.host, port: spec.port, url: spec.url, file, installedAt: new Date().toISOString() });
    return { ok: true, platform: 'linux', service: SERVICE, ...spec, enabled, dryRun, report };
  }

  if (isWindows()) {
    const tr = `${process.execPath} ${JSON.stringify(binPath)} ui start --host ${spec.host} --port ${spec.port}`;
    const args = ['/Create', '/TN', TASK_NAME, '/SC', 'ONLOGON', '/RL', 'LIMITED', '/F', '/TR', tr];
    const report = [];
    if (dryRun) {
      report.push({ file: 'schtasks', action: 'would-create', note: args.join(' ') });
    } else {
      const r = run('schtasks', args);
      if (r.status !== 0) throw new Error((r.stderr || r.stdout || 'schtasks create failed').trim());
      report.push({ file: 'schtasks', action: 'created' });
      const start = run('schtasks', ['/Run', '/TN', TASK_NAME]);
      report.push({ file: 'schtasks', action: start.status === 0 ? 'started' : 'start-error', note: (start.stderr || start.stdout || '').trim().slice(0, 300) });
      writeState(p, { platform: 'windows', host: spec.host, port: spec.port, url: spec.url, task: TASK_NAME, installedAt: new Date().toISOString() });
    }
    return { ok: true, platform: 'windows', task: TASK_NAME, ...spec, dryRun, report };
  }

  throw new Error(`aks ui install is supported on Linux (systemd --user) and Windows (schtasks). Current platform: ${process.platform}`);
}

export function removeUiService(p = paths(), opts = {}) {
  const dryRun = opts.dryRun === true;
  const report = [];
  if (isLinux()) {
    const file = path.join(systemdDir(p), `${SERVICE}.service`);
    const canSystemctl = !p.override && hasSystemd();
    if (!dryRun && canSystemctl) {
      run('systemctl', ['--user', 'disable', '--now', `${SERVICE}.service`]);
    }
    if (fs.existsSync(file)) {
      if (!dryRun) fs.unlinkSync(file);
      report.push({ file, action: dryRun ? 'would-remove' : 'removed' });
    } else {
      report.push({ file, action: 'missing' });
    }
    if (!dryRun && canSystemctl) run('systemctl', ['--user', 'daemon-reload']);
    if (!dryRun) removeState(p);
    return { ok: true, platform: 'linux', service: SERVICE, dryRun, report };
  }
  if (isWindows()) {
    if (dryRun) {
      report.push({ file: 'schtasks', action: 'would-delete', note: TASK_NAME });
    } else {
      run('schtasks', ['/End', '/TN', TASK_NAME]);
      const r = run('schtasks', ['/Delete', '/TN', TASK_NAME, '/F']);
      report.push({ file: 'schtasks', action: r.status === 0 ? 'removed' : 'error', note: (r.stderr || r.stdout || '').trim().slice(0, 300) });
      removeState(p);
    }
    return { ok: true, platform: 'windows', task: TASK_NAME, dryRun, report };
  }
  throw new Error(`aks ui remove is supported on Linux and Windows. Current platform: ${process.platform}`);
}

export function stopUiService(p = paths(), opts = {}) {
  const dryRun = opts.dryRun === true;
  if (isLinux()) {
    if (dryRun) return { ok: true, platform: 'linux', dryRun, action: 'would-stop' };
    const r = run('systemctl', ['--user', 'stop', `${SERVICE}.service`]);
    return { ok: r.status === 0, platform: 'linux', action: 'stop', note: (r.stderr || r.stdout || '').trim().slice(0, 300) };
  }
  if (isWindows()) {
    if (dryRun) return { ok: true, platform: 'windows', dryRun, action: 'would-stop' };
    const r = run('schtasks', ['/End', '/TN', TASK_NAME]);
    return { ok: r.status === 0, platform: 'windows', action: 'stop', note: (r.stderr || r.stdout || '').trim().slice(0, 300) };
  }
  throw new Error(`aks ui stop is supported on Linux and Windows. Current platform: ${process.platform}`);
}

export function uiServiceStatus(p = paths()) {
  const state = readState(p);
  if (isLinux()) {
    const file = path.join(systemdDir(p), `${SERVICE}.service`);
    const installed = fs.existsSync(file);
    let systemd = null;
    if (hasSystemd()) {
      const r = run('systemctl', ['--user', 'is-active', `${SERVICE}.service`]);
      const e = run('systemctl', ['--user', 'is-enabled', `${SERVICE}.service`]);
      systemd = { active: (r.stdout || '').trim(), enabled: (e.stdout || '').trim() };
    }
    return { ok: true, platform: 'linux', installed, file, state, systemd, url: state?.url || null };
  }
  if (isWindows()) {
    const r = run('schtasks', ['/Query', '/TN', TASK_NAME, '/FO', 'LIST']);
    const installed = r.status === 0;
    return { ok: true, platform: 'windows', installed, task: TASK_NAME, state, url: state?.url || null, details: installed ? (r.stdout || '').trim().slice(0, 800) : null };
  }
  return { ok: false, platform: process.platform, supported: false, state, url: state?.url || null };
}

export function openUiUrl(url) {
  const u = String(url || '').trim();
  if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/|$)/.test(u)) {
    throw new Error(`Refusing to open non-local URL: ${u}`);
  }
  if (isWindows()) {
    const r = spawnSync('cmd', ['/c', 'start', '', u], { stdio: 'ignore' });
    return { ok: r.status === 0, url: u, command: 'cmd /c start' };
  }
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const r = spawnSync(cmd, [u], { stdio: 'ignore' });
  return { ok: r.status === 0, url: u, command: cmd };
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { hashText } from '../../util.mjs';

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'coverage', '.bb', '.cache', 'tmp', '.tmp']);
const SKIP_PATHS = new Set([
  '.ai/TASKS.md',
  '.ai/handoff',
  '.ai/HANDOFF',
  '.ai/knowledge',
  '.ai/Knowledge',
  '.ai/Memory',
  '.ai/reports',
  '.ai/Reports',
  '.ai/runs',
  'Reports',
]);
const MAX_FILES = 5000;
const MAX_HASH_BYTES = 32 * 1024 * 1024;
const SECRET_ENV = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|SESSION|PRIVATE_KEY|API_KEY)/i;

function shouldSkip(rel) {
  if (!rel) return false;
  if (SKIP_PATHS.has(rel)) return true;
  for (const prefix of SKIP_PATHS) {
    if (prefix.includes('/') || prefix === 'Reports') {
      if (rel === prefix || rel.startsWith(`${prefix}/`)) return true;
    }
  }
  return false;
}

function digestBuffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function fileDigest(file, budget) {
  const stat = fs.statSync(file);
  if (stat.size <= budget) {
    return { digest: digestBuffer(fs.readFileSync(file)), size: stat.size, truncated: false };
  }
  const handle = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(Math.min(64 * 1024, stat.size));
    fs.readSync(handle, head, 0, head.length, 0);
    const tail = Buffer.alloc(Math.min(64 * 1024, stat.size));
    fs.readSync(handle, tail, 0, tail.length, Math.max(0, stat.size - tail.length));
    return { digest: digestBuffer(Buffer.concat([head, tail, Buffer.from(String(stat.size))])), size: stat.size, truncated: true };
  } finally {
    fs.closeSync(handle);
  }
}

function gitValue(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  if (result.status !== 0) return null;
  return result.stdout;
}

export function artifactSnapshot(project) {
  const root = project?.path ? path.resolve(project.path) : null;
  if (!root) {
    const id = hashText(`pathless:${project?.id ?? project?.name ?? 'unknown'}`);
    return { id, base: null, diffHash: null, configHash: null, files: 0, skipped: 0, filesDigest: id, pathless: true };
  }
  if (!fs.existsSync(root)) throw new Error(`Project path does not exist: ${root}`);
  const entries = [];
  let bytes = 0;
  let skipped = 0;
  const walk = (dir, relDir = '') => {
    if (entries.length >= MAX_FILES) return;
    let children;
    try {
      children = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    children.sort((a, b) => a.name.localeCompare(b.name));
    for (const child of children) {
      const rel = relDir ? `${relDir}/${child.name}` : child.name;
      if (child.isSymbolicLink()) continue;
      if (child.isDirectory()) {
        if (SKIP_DIRS.has(child.name) || shouldSkip(rel)) continue;
        walk(path.join(dir, child.name), rel);
        continue;
      }
      if (!child.isFile() || shouldSkip(rel)) continue;
      if (entries.length >= MAX_FILES) { skipped += 1; continue; }
      const full = path.join(dir, child.name);
      try {
        const remaining = Math.max(1024, MAX_HASH_BYTES - bytes);
        const info = fileDigest(full, remaining);
        bytes += info.size;
        entries.push({ path: rel, size: info.size, digest: info.digest, truncated: info.truncated });
      } catch {
        skipped += 1;
      }
    }
  };
  walk(root);
  const filesDigest = hashText(entries.map((entry) => `${entry.path}\0${entry.size}\0${entry.digest}`).join('\n'));
  const qualityEntries = entries.filter((entry) => entry.path === '.ai/quality.yml' || entry.path === '.ai/quality.md');
  const configHash = hashText(qualityEntries.map((entry) => `${entry.path}:${entry.digest}`).join('|'));
  const base = gitValue(root, ['rev-parse', 'HEAD'])?.trim() || null;
  const diff = base ? gitValue(root, ['diff', '--binary', 'HEAD']) : null;
  const diffHash = diff ? hashText(diff) : null;
  const id = hashText(JSON.stringify({ base, diffHash, filesDigest, configHash, files: entries.length, skipped }));
  return {
    id,
    base,
    diffHash,
    configHash,
    files: entries.length,
    skipped,
    filesDigest,
  };
}

export function safeEnvironment(source = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(source ?? {})) {
    if (typeof value !== 'string') continue;
    if (SECRET_ENV.test(key)) continue;
    env[key] = value;
  }
  return env;
}

export function publicEnvironment(env) {
  return {
    platform: process.platform,
    arch: process.arch,
    node: process.versions.node,
    keys: Object.keys(env).sort(),
  };
}

export function executeCommand({ project, command, timeoutMs = 120_000, env = process.env }) {
  const root = project?.path ? path.resolve(project.path) : process.cwd();
  const cleanEnv = safeEnvironment(env);
  const started = Date.now();
  const result = spawnSync(String(command), {
    cwd: root,
    shell: true,
    encoding: 'utf8',
    env: cleanEnv,
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  const durationMs = Date.now() - started;
  const stdout = typeof result.stdout === 'string' ? result.stdout : '';
  const stderr = typeof result.stderr === 'string' ? result.stderr : '';
  let output = `${stdout}${stderr}`;
  if (result.error) output += `${output ? '\n' : ''}${result.error.message}`;
  const timedOut = result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM' && durationMs >= timeoutMs - 50;
  const exitCode = typeof result.status === 'number' ? result.status : null;
  const signal = result.signal ?? null;
  const error = result.error ? String(result.error.message ?? result.error) : null;
  let status = 'failed';
  if (error || timedOut) status = 'error';
  else if (exitCode === 0) status = 'passed';
  return {
    exitCode,
    signal,
    status,
    output,
    outputDigest: hashText(output),
    durationMs,
    error,
    timedOut,
    env: cleanEnv,
  };
}

export function redFailureIsEnvironment(output, exitCode, signal, error) {
  if (error) return true;
  if (signal) return true;
  if (exitCode === null) return true;
  if (exitCode === 126 || exitCode === 127) return true;
  return /command not found|not recognized as an internal or external command|ENOENT|spawn .* ENOENT/i.test(output);
}

export function redReasonMatches(output, reason) {
  const clean = String(reason ?? '').trim();
  if (!clean) return false;
  return String(output ?? '').toLowerCase().includes(clean.toLowerCase());
}

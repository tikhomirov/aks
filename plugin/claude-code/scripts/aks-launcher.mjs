#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptFile = fileURLToPath(import.meta.url);
const scriptDir = path.dirname(scriptFile);

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Locate the AKS CLI entry point.
 * Order: AKS_BIN, AKS_ROOT/bin/aks, repo-relative bin/aks,
 * bundled runtime/bin/aks, ~/.local/bin/aks, then `aks` entries on PATH.
 */
export function resolveAksBin({
  env = process.env,
  scriptDirectory = scriptDir,
  platform = process.platform,
} = {}) {
  const candidates = [];
  if (env.AKS_BIN) candidates.push(env.AKS_BIN);
  if (env.AKS_ROOT) candidates.push(path.join(env.AKS_ROOT, 'bin', 'aks'));
  candidates.push(path.resolve(scriptDirectory, '../../../bin/aks'));
  candidates.push(path.resolve(scriptDirectory, '../runtime/bin/aks'));
  const home = env.HOME || os.homedir();
  candidates.push(path.join(home, '.local/bin/aks'));
  const pathValue = env.PATH ?? env.Path ?? '';
  const names = platform === 'win32' ? ['aks.cmd', 'aks.exe', 'aks'] : ['aks'];
  for (const dir of String(pathValue).split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) candidates.push(path.join(dir, name));
  }
  for (const candidate of candidates) {
    if (candidate && isFile(candidate)) return path.resolve(candidate);
  }
  return null;
}

function looksLikeNodeScript(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.mjs' || ext === '.js' || ext === '.cjs') return true;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(128);
      const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
      return /^#!.*\bnode\b/.test(buffer.subarray(0, read).toString('utf8'));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

export function invocationFor(binPath, args = [], { execPath = process.execPath } = {}) {
  if (looksLikeNodeScript(binPath)) {
    return { command: execPath, args: [binPath, ...args] };
  }
  return { command: binPath, args: [...args] };
}

async function main() {
  try {
    const binPath = resolveAksBin();
    if (!binPath) {
      process.stderr.write(
        'AKS CLI not found. Set AKS_BIN, AKS_ROOT or install AKS (bin/aks, ~/.local/bin/aks, or aks on PATH).\n',
      );
      process.exitCode = 127;
      return;
    }
    const invocation = invocationFor(binPath, process.argv.slice(2));
    const child = spawn(invocation.command, invocation.args, {
      stdio: 'inherit',
      env: process.env,
    });
    child.on('error', (error) => {
      process.stderr.write(`Failed to start AKS: ${error.message}\n`);
      process.exitCode = 127;
    });
    child.on('exit', (code, signal) => {
      if (signal) {
        process.kill(process.pid, signal);
        return;
      }
      process.exitCode = code ?? 1;
    });
  } catch (error) {
    process.stderr.write(`AKS launcher error: ${error.message}\n`);
    process.exitCode = 127;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(scriptFile);
if (isMain) await main();

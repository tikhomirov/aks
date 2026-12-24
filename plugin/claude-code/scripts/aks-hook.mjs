#!/usr/bin/env node
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { invocationFor, resolveAksBin } from './aks-launcher.mjs';

const EVENT_BY_HOOK = {
  SessionStart: 'session-start',
  UserPromptSubmit: 'user-prompt-submit',
  Stop: 'stop',
  SessionEnd: 'session-end',
};

const FALLBACK_CONTEXT = '# AKS\n\nAKS local memory, recall, history and task tools are available. Use AKS on demand and never store secrets.';

function eventFromInput(stdin, explicit) {
  if (explicit) return explicit;
  try {
    const parsed = JSON.parse(stdin);
    const hookEvent = parsed?.hook_event_name;
    if (hookEvent && EVENT_BY_HOOK[hookEvent]) return EVENT_BY_HOOK[hookEvent];
  } catch { /* broken stdin is tolerated */ }
  return '';
}

function emitFallbackSessionStart() {
  const payload = {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: FALLBACK_CONTEXT,
    },
  };
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

async function main() {
  let stdin = '';
  try {
    if (!process.stdin.isTTY) stdin = fs.readFileSync(0, 'utf8');
  } catch {
    stdin = '';
  }
  const event = eventFromInput(stdin, process.argv[2]);
  if (!event) return;
  try {
    const binPath = resolveAksBin();
    if (!binPath) {
      if (event === 'session-start') emitFallbackSessionStart();
      return;
    }
    const invocation = invocationFor(binPath, ['hook', 'claude', event]);
    const result = spawnSync(invocation.command, invocation.args, {
      input: stdin,
      encoding: 'utf8',
      timeout: 15000,
      env: process.env,
    });
    if (!result.error && result.status === 0 && result.stdout) {
      process.stdout.write(result.stdout);
      return;
    }
  } catch { /* hooks must never break the session */ }
  if (event === 'session-start') emitFallbackSessionStart();
}

try {
  await main();
} catch { /* swallow all errors */ }
process.exitCode = 0;

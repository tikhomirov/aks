import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-governance-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  const run = (args) => spawnSync(process.execPath, [bin, ...args], { cwd: project, env, encoding: 'utf8' });
  const json = (args) => {
    const result = run([...args, '--json']);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  return { run, json, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('governance: agent ACL, decision lifecycle and human-confirmed drift inbox', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    s.json(['project', 'init', '--code', 'DEM']);
    const task = s.json(['task', 'start', 'Governance task', '--kind', 'docs']);

    const registered = s.json(['agent', 'register', 'reviewer', '--role', 'verifier', '--name', 'Reviewer']);
    assert.equal(registered.agent.role, 'verifier');
    assert.equal(s.json(['agent', 'list']).length, 1);

    s.json(['agent', 'revoke', 'reviewer', '--namespace', 'project']);
    const denied = s.run(['remember', 'Denied write', '--scope', 'project', '--key', 'denied.note', '--agent-id', 'reviewer', '--json']);
    assert.notEqual(denied.status, 0);
    assert.match(`${denied.stdout}\n${denied.stderr}`, /access denied/i);
    s.json(['agent', 'grant', 'reviewer', '--namespace', 'project', '--read', '--write']);
    const allowed = s.json(['remember', 'Allowed write', '--scope', 'project', '--key', 'allowed.note', '--agent-id', 'reviewer']);
    assert.equal(allowed.action, 'created');

    const decision = s.json([
      'decision', 'create', '--scope', 'project', '--key', 'storage', '--title', 'Storage choice',
      '--context', 'Choose the store', '--options', 'SQLite|Postgres', '--blocking', '--agent-id', 'reviewer',
    ]);
    assert.equal(decision.decision.status, 'open');
    assert.equal(decision.decision.options.length, 2);
    assert.equal(decision.decision.blocking, 1);
    const open = s.json(['decision', 'list', '--status', 'open']);
    assert.ok(open.some((entry) => entry.memory_id === decision.memory.id));
    const resolved = s.json([
      'decision', 'resolve', `m_${decision.memory.id}`, '--choice', '1', '--rationale', 'Local-first and offline',
      '--agent-id', 'reviewer',
    ]);
    assert.equal(resolved.decision.status, 'resolved');
    assert.equal(resolved.decision.chosen_option, 1);
    assert.equal(resolved.decision.rationale, 'Local-first and offline');
    const reopened = s.json(['decision', 'reopen', `m_${decision.memory.id}`, '--agent-id', 'reviewer']);
    assert.equal(reopened.decision.status, 'open');

    const rule = s.json(['remember', 'All timestamps are UTC', '--scope', 'project', '--type', 'rule', '--key', 'rule.time', '--agent-id', 'reviewer']);
    const drift = s.json([
      'drift', 'flag', '--memory', `m_${rule.memory.id}`, '--observation', 'Code uses local time',
      '--evidence', 'src/time.mjs', '--task', task.task.id, '--agent-id', 'reviewer',
    ]);
    assert.equal(drift.report.status, 'open');
    assert.equal(drift.report.memory_id, rule.memory.id);
    assert.equal(s.json(['drift', 'list']).length, 1);

    const deniedAccept = s.run([
      'drift', 'resolve', String(drift.report.id), '--accept', '--rule', 'All timestamps are UTC ISO',
      '--role', 'agent', '--note', 'Agent cannot change rules', '--json',
    ]);
    assert.notEqual(deniedAccept.status, 0);
    assert.match(`${deniedAccept.stdout}\n${deniedAccept.stderr}`, /human/i);

    const accepted = s.json([
      'drift', 'resolve', String(drift.report.id), '--accept', '--rule', 'All timestamps are UTC ISO',
      '--role', 'human', '--note', 'Новое правило от человека',
    ]);
    assert.equal(accepted.report.status, 'accepted');
    assert.ok(accepted.rule_memory_id);
    const newRule = s.json(['get', `m_${accepted.rule_memory_id}`]);
    assert.match(newRule.body, /UTC ISO/);
    assert.equal(s.json(['drift', 'list']).length, 0);
  } finally {
    s.cleanup();
  }
});

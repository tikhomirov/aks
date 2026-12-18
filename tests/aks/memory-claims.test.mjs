import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-claims-'));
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
  return { aksHome, run, json, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('memory claims block foreign replacement until released or expired', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const created = s.json(['remember', 'Claimed fact', '--scope', 'global', '--key', 'claim.key']);
    const id = created.memory.id;

    const claimed = s.json(['claim', `m_${id}`, '--agent-id', 'agent-a', '--ttl-minutes', '15']);
    assert.equal(claimed.action, 'claimed');
    assert.equal(claimed.claim.agent_id, 'agent-a');
    assert.ok(claimed.claim.expires_at > Date.now());

    const busy = s.run(['claim', `m_${id}`, '--agent-id', 'agent-b', '--json']);
    assert.equal(busy.status, 2);
    assert.equal(JSON.parse(busy.stdout).action, 'conflict');

    const blocked = s.run(['remember', 'Foreign overwrite', '--scope', 'global', '--key', 'claim.key', '--replace', '--expected-revision', '1', '--agent-id', 'agent-b', '--json']);
    assert.notEqual(blocked.status, 0);
    assert.match(`${blocked.stdout}\n${blocked.stderr}`, /claimed/i);

    const ownerReplace = s.json(['remember', 'Owner overwrite', '--scope', 'global', '--key', 'claim.key', '--replace', '--expected-revision', '1', '--agent-id', 'agent-a']);
    assert.equal(ownerReplace.action, 'replaced');

    const wrongRelease = s.run(['release', `m_${id}`, '--agent-id', 'agent-b', '--json']);
    assert.equal(wrongRelease.status, 2);
    const released = s.json(['release', `m_${id}`, '--agent-id', 'agent-a']);
    assert.equal(released.action, 'released');

    const afterRelease = s.json(['remember', 'After release', '--scope', 'global', '--key', 'claim.key', '--replace', '--expected-revision', '2', '--agent-id', 'agent-b']);
    assert.equal(afterRelease.action, 'replaced');

    s.json(['claim', `m_${id}`, '--agent-id', 'agent-b']);
    const db = new DatabaseSync(path.join(s.aksHome, 'data/aks.db'));
    db.prepare("UPDATE memory_claims SET expires_at = 1 WHERE memory_id = ? AND status = 'active'").run(id);
    db.close();
    const expiredTakeover = s.json(['claim', `m_${id}`, '--agent-id', 'agent-a']);
    assert.equal(expiredTakeover.action, 'claimed');
    assert.equal(expiredTakeover.claim.agent_id, 'agent-a');
  } finally {
    s.cleanup();
  }
});

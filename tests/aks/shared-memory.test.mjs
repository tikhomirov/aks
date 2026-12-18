import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-shared-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  const run = (args, options = {}) => spawnSync(process.execPath, [bin, ...args], {
    cwd: options.cwd ?? project,
    env: { ...env, ...(options.env ?? {}) },
    encoding: 'utf8',
  });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  return { root, home, aksHome, project, run, json, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('shared memory: handoff, task board, private channel and conflict inbox', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    s.json(['project', 'init', '--code', 'DEM']);
    const started = s.json(['task', 'start', 'Shared memory task', '--kind', 'docs']);
    const taskId = started.task.id;

    const pinned = s.json(['remember', 'Pinned context for shared work', '--scope', 'task', '--task-id', taskId, '--key', 'pinned.context', '--pin']);
    assert.equal(pinned.memory.pinned, 1);

    const handoff = s.json([
      'handoff', '--task', taskId, '--from', 'implementer', '--to', 'verifier',
      '--summary', 'Ready for review', '--artifact', 'Reports/DEM-1.md', '--question', 'Coverage enough?',
    ]);
    assert.equal(handoff.action, 'created');
    assert.equal(handoff.memory.channel, 'handoff');
    const meta = JSON.parse(handoff.memory.metadata);
    assert.equal(meta.from, 'implementer');
    assert.equal(meta.to, 'verifier');
    assert.deepEqual(meta.artifacts, ['Reports/DEM-1.md']);

    const board = s.json(['board', '--task', taskId]);
    assert.equal(board.task.id, taskId);
    assert.ok(board.pinned.some((entry) => entry.key === 'pinned.context'));
    assert.equal(board.handoffs.length, 1);
    assert.equal(board.handoffs[0].from, 'implementer');
    assert.equal(board.handoffs[0].to, 'verifier');
    assert.equal(board.handoffs[0].summary, 'Ready for review');
    assert.deepEqual(board.handoffs[0].artifacts, ['Reports/DEM-1.md']);
    assert.deepEqual(board.handoffs[0].questions, ['Coverage enough?']);
    assert.match(board.text, /Ready for review/);

    s.json(['remember', 'Private implementer note', '--scope', 'project', '--channel', 'private', '--agent-id', 'agent-impl', '--key', 'private.note']);
    assert.equal(s.json(['recall', 'Private implementer', '--agent-id', 'agent-impl']).items.length, 1);
    assert.equal(s.json(['recall', 'Private implementer', '--agent-id', 'agent-ver']).items.length, 0);
    assert.equal(s.json(['recall', 'Private implementer']).items.length, 0);

    s.json(['remember', 'First choice', '--scope', 'global', '--key', 'choice.shared', '--type', 'decision']);
    const conflict = s.run(['remember', 'Second choice', '--scope', 'global', '--key', 'choice.shared', '--type', 'decision', '--json']);
    assert.equal(conflict.status, 2, conflict.stderr);
    const candidate = JSON.parse(conflict.stdout);
    assert.equal(candidate.action, 'conflict');
    const open = s.json(['conflicts']);
    const item = open.find((entry) => entry.right_id === candidate.memory.id);
    assert.ok(item, 'conflict must be recorded');
    assert.equal(item.status, 'open');

    s.json(['resolve', `m_${candidate.memory.id}`]);
    const after = s.json(['conflicts']);
    assert.ok(!after.some((entry) => entry.right_id === candidate.memory.id), 'resolved conflict leaves the open inbox');
    const all = s.json(['conflicts', '--all']);
    assert.ok(all.some((entry) => entry.right_id === candidate.memory.id && entry.status === 'resolved'));
  } finally {
    s.cleanup();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-strategy-'));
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

test('strategy, plan and cycle loop stops when further improvement is exhausted or guardrails regress', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    s.json(['project', 'init', '--code', 'DEM']);
    const task = s.json(['task', 'start', 'Strategy loop task', '--kind', 'docs']);

    const strategy = s.json([
      'strategy', 'create', '--title', 'AKS strategy',
      '--vision', 'Shared local memory for agents',
      '--value', 'Local-first knowledge', '--differentiation', 'SQLite + BB integration',
      '--goals', 'Adoption|Trust', '--metrics', 'quality=8|coverage=90',
      '--guardrails', 'coverage>=80', '--horizon', 'quarter',
    ]);
    assert.equal(strategy.strategy.status, 'active');
    assert.deepEqual(strategy.strategy.goals, ['Adoption', 'Trust']);
    assert.equal(strategy.strategy.guardrails[0], 'coverage>=80');
    assert.equal(s.json(['strategy', 'list']).length, 1);

    const plan = s.json([
      'plan', 'create', '--strategy', String(strategy.strategy.id),
      '--title', 'Shared memory MVP', '--goal', 'Ship board, ACL and loops',
      '--scope', 'core and BB', '--risks', 'schema migration', '--rollback', 'revert cycle',
    ]);
    assert.equal(plan.plan.status, 'ready');
    assert.equal(plan.plan.strategy_id, strategy.strategy.id);

    const cycle1 = s.json([
      'cycle', 'start', '--kind', 'implementation', '--plan', String(plan.plan.id), '--task', task.task.id,
      '--hypothesis', 'Claim guard improves safety', '--baseline', 'score=7;coverage=88', '--guardrails', 'coverage>=80',
    ]);
    assert.equal(cycle1.cycle.status, 'open');
    assert.equal(cycle1.cycle.iteration, 1);
    const closed1 = s.json(['cycle', 'close', String(cycle1.cycle.id), '--evaluation', 'score=8;coverage=90', '--verdict', 'keep', '--note', 'improved']);
    assert.equal(closed1.cycle.status, 'closed');
    assert.equal(closed1.cycle.improvement, 3);
    assert.equal(closed1.cycle.guardrail_violation, 0);

    for (const iteration of [2, 3]) {
      const started = s.json([
        'cycle', 'start', '--kind', 'implementation', '--plan', String(plan.plan.id), '--task', task.task.id,
        '--hypothesis', `No-op ${iteration}`, '--baseline', 'score=8;coverage=90', '--guardrails', 'coverage>=80',
      ]);
      assert.equal(started.cycle.iteration, iteration);
      s.json(['cycle', 'close', String(started.cycle.id), '--evaluation', 'score=8;coverage=90', '--verdict', 'iterate', '--note', 'nothing new']);
    }
    const status = s.json(['cycle', 'status', '--plan', String(plan.plan.id), '--patience', '2']);
    assert.equal(status.recommended, 'stop');
    assert.equal(status.no_improvement_streak, 2);
    assert.match(status.reason, /no improvement/i);

    const plan2 = s.json(['plan', 'create', '--title', 'Guardrail plan', '--goal', 'Protect coverage']);
    const guarded = s.json([
      'cycle', 'start', '--kind', 'planning', '--plan', String(plan2.plan.id),
      '--hypothesis', 'Faster tests at any cost', '--baseline', 'score=8;coverage=85', '--guardrails', 'coverage>=80',
    ]);
    const violated = s.json(['cycle', 'close', String(guarded.cycle.id), '--evaluation', 'score=9;coverage=78', '--verdict', 'keep']);
    assert.equal(violated.cycle.guardrail_violation, 1);
    const guardedStatus = s.json(['cycle', 'status', '--plan', String(plan2.plan.id)]);
    assert.equal(guardedStatus.recommended, 'stop');
    assert.match(guardedStatus.reason, /guardrail/i);
  } finally {
    s.cleanup();
  }
});

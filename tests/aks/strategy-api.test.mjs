import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKnowledgeStore } from '../../src/aks/api.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-strategy-api-'));
  const home = path.join(root, 'home');
  const workspace = path.join(root, 'project');
  fs.mkdirSync(workspace, { recursive: true });
  const store = createKnowledgeStore({ home });
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const a = store.bindProject({ serverId: 'server', externalProjectId: 'a', name: 'Alpha', path: workspace, code: 'ALP' });
  const b = store.bindProject({ serverId: 'server', externalProjectId: 'b', name: 'Beta', code: 'BET' });
  return {
    store,
    home,
    a,
    b,
    contextA: { projectId: a.id, agentId: 'agent-a', role: 'orchestrator' },
    contextB: { projectId: b.id, agentId: 'agent-b', role: 'orchestrator' },
  };
}

test('strategy, plan and cycle API is project-scoped and computes the stop rule', (t) => {
  const { store, contextA, contextB } = fixture(t);
  const createdStrategy = store.strategyCreate({ ...contextA, role: 'human' }, {
    title: 'Shared memory direction',
    vision: 'Local-first knowledge',
    valueProposition: 'Agents share one durable store',
    differentiation: 'SQLite + BB integration',
    goals: ['Adoption', 'Trust'],
    metrics: ['quality=8', 'coverage=90'],
    guardrails: ['coverage>=80'],
    horizon: 'quarter',
  });
  assert.equal(createdStrategy.strategy.project_id, contextA.projectId);
  assert.deepEqual(createdStrategy.strategy.goals, ['Adoption', 'Trust']);
  assert.equal(store.strategyList(contextA).length, 1);
  assert.equal(store.strategyList(contextB).length, 0);
  assert.equal(store.strategyGet(contextA, { id: createdStrategy.strategy.id }).title, 'Shared memory direction');
  assert.throws(() => store.strategyGet(contextB, { id: createdStrategy.strategy.id }), /not found/i);

  const createdPlan = store.planCreate({ ...contextA, role: 'planner' }, {
    strategyId: createdStrategy.strategy.id,
    title: 'MVP plan',
    goal: 'Ship cycles and roles',
    scope: 'core and BB',
    risks: 'schema migration',
    rollbackPlan: 'revert cycle',
  });
  assert.equal(createdPlan.plan.project_id, contextA.projectId);
  assert.equal(createdPlan.plan.strategy_id, createdStrategy.strategy.id);
  assert.equal(store.planList(contextA, { strategyId: createdStrategy.strategy.id }).length, 1);
  assert.equal(store.planList(contextB).length, 0);
  assert.equal(store.planGet(contextA, { id: createdPlan.plan.id }).title, 'MVP plan');
  assert.throws(() => store.planGet(contextB, { id: createdPlan.plan.id }), /not found/i);
  assert.throws(() => store.planCreate({ ...contextB, role: 'planner' }, {
    strategyId: createdStrategy.strategy.id, title: 'Cross project', goal: 'Must fail',
  }), /another project/i);

  const first = store.cycleStart(contextA, {
    kind: 'implementation',
    planId: createdPlan.plan.id,
    hypothesis: 'Guardrails keep quality',
    baseline: 'score=7;coverage=88',
    guardrails: ['coverage>=80'],
  });
  assert.equal(first.cycle.project_id, contextA.projectId);
  assert.equal(first.cycle.iteration, 1);
  assert.equal(store.cycleGet(contextA, { id: first.cycle.id }).status, 'open');
  assert.throws(() => store.cycleGet(contextB, { id: first.cycle.id }), /not found/i);
  assert.equal(store.cycleList(contextB).length, 0);
  assert.throws(() => store.cycleClose(contextB, {
    id: first.cycle.id, evaluation: 'score=8;coverage=90', verdict: 'keep',
  }), /not found/i);
  assert.throws(() => store.cycleStart(contextB, {
    planId: createdPlan.plan.id, hypothesis: 'Cross project cycle',
  }), /another project/i);

  const closed = store.cycleClose(contextA, {
    id: first.cycle.id,
    evaluation: 'score=8;coverage=90',
    verdict: 'keep',
    note: 'improved',
  });
  assert.equal(closed.cycle.status, 'closed');
  assert.equal(closed.cycle.improvement, 3);
  assert.equal(closed.cycle.guardrail_violation, 0);

  for (const iteration of [2, 3]) {
    const started = store.cycleStart(contextA, {
      kind: 'implementation',
      planId: createdPlan.plan.id,
      hypothesis: `No-op ${iteration}`,
      baseline: 'score=8;coverage=90',
      guardrails: ['coverage>=80'],
    });
    assert.equal(started.cycle.iteration, iteration);
    store.cycleClose(contextA, {
      id: started.cycle.id,
      evaluation: 'score=8;coverage=90',
      verdict: 'iterate',
      note: 'nothing new',
    });
  }
  const status = store.cycleStatus(contextA, { planId: createdPlan.plan.id, patience: 2 });
  assert.equal(status.recommended, 'stop');
  assert.equal(status.no_improvement_streak, 2);
  assert.equal(status.cycles.length, 3);
  assert.equal(store.cycleStatus(contextB, { planId: createdPlan.plan.id }).cycles.length, 0);
  assert.equal(store.cycleList(contextA, { planId: createdPlan.plan.id }).length, 3);
  assert.equal(store.cycleList(contextB, { planId: createdPlan.plan.id }).length, 0);
  assert.throws(() => store.cycleStart(contextA, {
    planId: createdPlan.plan.id, hypothesis: 'Would be an automatic fourth attempt',
  }), /Cycle stop rule:.*no improvement/i);
});

test('open blocking decisions block task start and unblock until resolved', (t) => {
  const { store, contextA, contextB } = fixture(t);
  const decision = store.decisionCreate(contextA, {
    key: 'storage',
    title: 'Choose storage engine',
    context: 'Before implementing the storage layer',
    options: ['SQLite', 'Postgres'],
    blocking: true,
  });
  assert.equal(decision.decision.status, 'open');
  assert.equal(decision.decision.blocking, 1);
  assert.equal(store.decisionList(contextA).length, 1);
  assert.equal(store.decisionList(contextB).length, 0);

  assert.throws(() => store.taskStart(contextA, {
    description: 'Storage task', kind: 'docs',
  }), /blocking decision m_\d+.*Choose storage engine/i);
  const blockedTasks = store.taskList(contextA);
  assert.equal(blockedTasks.length, 1);
  assert.equal(blockedTasks[0].status, 'blocked');
  assert.match(blockedTasks[0].id, /^ALP-1$/);

  assert.throws(() => store.taskUnblock(contextA, {
    taskId: blockedTasks[0].id, note: 'Try anyway',
  }), /blocking decision/i);

  const resolved = store.decisionResolve(contextA, {
    id: `m_${decision.memory.id}`,
    choice: 1,
    rationale: 'Local-first and offline',
  });
  assert.equal(resolved.decision.status, 'resolved');
  assert.equal(resolved.decision.chosen_option, 1);

  const unblocked = store.taskUnblock(contextA, {
    taskId: blockedTasks[0].id, note: 'Decision resolved',
  });
  assert.equal(unblocked.status, 'in_progress');
  assert.equal(store.decisionList(contextA).length, 0);
});

test('reopened blocking decision blocks again and non-blocking decisions do not block', (t) => {
  const { store, contextA } = fixture(t);
  const nonBlocking = store.decisionCreate(contextA, {
    key: 'naming', title: 'Naming preference', options: ['A', 'B'],
  });
  assert.equal(nonBlocking.decision.blocking, 0);
  const started = store.taskStart(contextA, { description: 'Unblocked task', kind: 'docs' });
  assert.equal(started.status, 'in_progress');

  const blocking = store.decisionCreate(contextA, {
    key: 'storage', title: 'Blocking storage choice', options: ['SQLite', 'Postgres'], blocking: true,
  });
  store.decisionResolve(contextA, {
    id: `m_${blocking.memory.id}`, choice: 1, rationale: 'Chosen',
  });
  store.decisionReopen(contextA, { id: `m_${blocking.memory.id}`, note: 'Reconsider' });
  assert.equal(store.decisionList(contextA).length, 2);
  assert.throws(() => store.taskStart(contextA, {
    description: 'Another task', kind: 'docs',
  }), /blocking decision.*Blocking storage choice/i);
});

test('agents cannot start another cycle after an observed guardrail stop in the same scope', (t) => {
  const { store, contextA } = fixture(t);
  const scope = { kind: 'planning', hypothesis: 'Keep coverage', guardrails: ['coverage>=80'] };
  const { cycle } = store.cycleStart(contextA, scope);
  assert.throws(() => store.cycleStart(contextA, scope), /is still open/);
  store.cycleClose(contextA, { id: cycle.id, evaluation: { coverage: 70 }, verdict: 'keep' });
  assert.throws(() => store.cycleStart(contextA, scope), /Cycle stop rule:.*guardrail violation/i);
  assert.equal(store.cycleList(contextA, { kind: 'planning' }).length, 1);
  assert.equal(store.cycleStart(contextA, { ...scope, kind: 'strategy' }).cycle.iteration, 1);

  const manual = { projectId: contextA.projectId, role: 'human' };
  assert.throws(() => store.cycleStart(manual, scope), /Cycle stop rule:.*guardrail violation/i);
  assert.throws(() => store.cycleStart({ projectId: contextA.projectId }, scope), /Cycle stop rule:.*guardrail violation/i);
  assert.equal(store.cycleList(contextA, { kind: 'planning' }).length, 1);
});

test('rising latency is not improvement and a fourth ordinary start after stop is rejected', (t) => {
  const { store, contextA } = fixture(t);
  const scope = { kind: 'implementation', hypothesis: 'Latency experiment' };
  const human = { projectId: contextA.projectId, role: 'human' };
  for (const [index, before, after, expected] of [[1, 150, 100, 50], [2, 100, 145, 0], [3, 145, 145, 0]]) {
    const { cycle } = store.cycleStart(human, { ...scope, baseline: { latency: before } });
    assert.equal(cycle.iteration, index);
    const { cycle: closed } = store.cycleClose(human, { id: cycle.id, evaluation: { latency: after } });
    assert.equal(closed.metrics_delta.latency, after - before);
    assert.equal(closed.improvement, expected);
  }
  assert.equal(store.cycleStatus(human, { kind: scope.kind }).recommended, 'stop');
  for (const context of [human, contextA, { projectId: contextA.projectId }]) {
    assert.throws(() => store.cycleStart(context, scope), /Cycle stop rule:.*no improvement/i);
  }
  assert.equal(store.cycleList(human, { kind: scope.kind }).length, 3);
});

test('a configured upper guardrail supports cost metrics and equality at the limit', (t) => {
  const { store, contextA } = fixture(t);
  const scope = { kind: 'planning', hypothesis: 'Bound API cost', guardrails: ['cost<=100'], baseline: { cost: 90 } };
  const a = store.cycleStart(contextA, scope).cycle;
  const atLimit = store.cycleClose(contextA, { id: a.id, evaluation: { cost: 100 } }).cycle;
  assert.equal(atLimit.guardrail_violation, 0);
  assert.equal(atLimit.improvement, 0);
  const b = store.cycleStart(contextA, scope).cycle;
  const over = store.cycleClose(contextA, { id: b.id, evaluation: { cost: 101 } }).cycle;
  assert.equal(over.guardrail_violation, 1);
  assert.equal(store.cycleStatus(contextA, { kind: scope.kind }).recommended, 'stop');
});

test('task cycle budget is human-owned, persistent and cannot be avoided by changing kind or plan', (t) => {
  const { store, home, contextA, contextB } = fixture(t);
  const human = { projectId: contextA.projectId, role: 'human' };
  const makeTask = (context, description) => {
    const created = store.taskStart(context, { description, kind: 'docs' });
    return (created.task ?? created).id;
  };
  const taskId = makeTask(contextA, 'Task with cycle budget');
  const sibling = makeTask(contextA, 'Independent task');
  assert.ok(taskId && sibling && taskId !== sibling);
  const limit = { taskId, maxCycles: 2 };
  assert.throws(() => store.cycleBudgetSet(contextA, limit), /not allowed to perform operation cycle_budget_set/i);
  assert.throws(() => store.cycleBudgetSet({projectId: contextB.projectId, role:'human'}, limit), /Task not found/);
  assert.throws(() => store.cycleBudgetSet(human, {taskId,maxCycles:0}), /between 1 and/);
  assert.deepEqual(store.cycleBudgetSet(human, limit), { taskId, maxCycles:2, used:0, remaining:2 });
  for (const [i,kind] of ['implementation','planning'].entries()) {
    const a=store.cycleStart(contextA, { taskId,kind,hypothesis:'Advance '+i,baseline:{score:i} });
    store.cycleClose(contextA,{ id:a.cycle.id,evaluation:{score:i+1},verdict:'keep' });
  }
  const plan=store.planCreate({ ...contextA, role: 'planner' },{title:'Different plan',goal:'Retain the task cap'}).plan;
  assert.throws(() => store.cycleStart(contextA, { taskId,kind:'strategy',planId:plan.id,hypothesis:'Third start' }), /budget exhausted/i);
  const reopened=createKnowledgeStore({home});
  try {
    assert.deepEqual(reopened.cycleStatus(contextA,{taskId,kind:'strategy',planId:plan.id}).budget,
      {taskId,maxCycles:2,used:2,remaining:0});
    assert.equal(reopened.cycleStatus(contextA,{taskId}).recommended,'stop');
    assert.equal(reopened.cycleStart(contextA,{taskId:sibling,hypothesis:'Independent work'}).cycle.iteration,1);
  } finally {reopened.close();}
  assert.deepEqual(store.cycleBudgetSet(human, {taskId,maxCycles:3}), { taskId,maxCycles:3,used:2,remaining:1 });
  assert.equal(store.cycleStart(contextA,{taskId,kind:'strategy',hypothesis:'Human raised the budget'}).cycle.iteration,1);
});

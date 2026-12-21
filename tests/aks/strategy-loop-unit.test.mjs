import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory } from '../../src/aks/db.mjs';
import { closeCycle, cycleStatus, getCycle, startCycle } from '../../src/aks/strategy.mjs';
import { paths } from '../../src/aks/paths.mjs';

test('cycle stop rule detects exhaustion and guardrail violation directly', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-strategy-unit-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const db = openMemory({ p: paths({ home }) });
  try {
    const project = { id: 'p_unit' };
    db.prepare('INSERT INTO projects(id, name, domains, created_at, last_seen) VALUES(?,?,?,?,?)')
      .run(project.id, 'Unit', '[]', Date.now(), Date.now());
    const one = startCycle(db, { project, kind: 'planning', hypothesis: 'A', baseline: 'score=8;coverage=85', guardrails: 'coverage>=80' }).cycle;
    assert.equal(closeCycle(db, one.id, { evaluation: 'score=8;coverage=85', verdict: 'iterate' }).cycle.stop_reason, 'no_improvement');
    assert.equal(cycleStatus(db, { planId: null, patience: 1 }).recommended, 'stop');
    const two = startCycle(db, { project, kind: 'planning', hypothesis: 'B', baseline: 'score=8;coverage=85', guardrails: 'coverage>=80' }).cycle;
    const closed = closeCycle(db, two.id, { evaluation: 'score=9;coverage=70', verdict: 'keep' }).cycle;
    assert.equal(closed.guardrail_violation, 1);
    assert.equal(closed.stop_reason, 'guardrail_violation');
  } finally {
    db.close();
  }
});

test('guardrails require finite measurements before closing a cycle', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-guardrail-unit-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const db = openMemory({ p: paths({ home }) });
  try {
    const project = { id: 'p_guardrail' };
    db.prepare('INSERT INTO projects(id, name, domains, created_at, last_seen) VALUES(?,?,?,?,?)')
      .run(project.id, 'Guardrail fixture', '[]', Date.now(), Date.now());
    const { cycle } = startCycle(db, {
      project, hypothesis: 'Required coverage plus improved score',
      baseline: { score: 8, coverage: 85 },
      guardrails: ['coverage>=80'],
    });
    for (const invalid of [{ score: 10 }, { score: 10, coverage: 'n/a' }, { score: 10, coverage: Infinity }]) {
      assert.throws(() => closeCycle(db, cycle.id, { evaluation: invalid }), /coverage/);
      const pending = getCycle(db, cycle.id);
      assert.equal(pending.status, 'open');
      assert.equal(pending.evaluation, null);
    }
    const { cycle: closed } = closeCycle(db, cycle.id, { evaluation: { score: 10, coverage: 80 } });
    assert.equal(closed.status, 'closed');
    assert.equal(closed.guardrail_violation, 0);
    const mixed = startCycle(db, {
      project, hypothesis: 'Known coverage regression even without reliability',
      guardrails: ['coverage>=80', 'reliability>=95'],
    }).cycle;
    const rejected = closeCycle(db, mixed.id, { evaluation: { coverage: 70 }, verdict: 'keep' }).cycle;
    assert.equal(rejected.guardrail_violation, 1);
    assert.equal(cycleStatus(db, { projectId: project.id }).recommended, 'stop');
  } finally {
    db.close();
  }
});

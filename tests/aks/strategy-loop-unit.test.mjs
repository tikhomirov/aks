import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory } from '../../src/aks/db.mjs';
import { closeCycle, cycleStatus, startCycle } from '../../src/aks/strategy.mjs';
import { paths } from '../../src/aks/paths.mjs';

test('cycle stop rule detects exhaustion and guardrail violation directly', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-strategy-unit-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const db = openMemory({ p: paths({ home }) });
  try {
    const project = { id: 'p_unit' };
    db.prepare('INSERT INTO projects(id, name, domains, created_at, last_seen) VALUES(?,?,?,?,?)')
      .run(project.id, 'Unit', '[]', Date.now(), Date.now());
    const one = startCycle(db, { project, kind: 'planning', hypothesis: 'A', baseline: 'score=8', guardrails: 'coverage>=80' }).cycle;
    assert.equal(closeCycle(db, one.id, { evaluation: 'score=8', verdict: 'iterate' }).cycle.stop_reason, 'no_improvement');
    assert.equal(cycleStatus(db, { planId: null, patience: 1 }).recommended, 'stop');
    const two = startCycle(db, { project, kind: 'planning', hypothesis: 'B', baseline: 'score=8;coverage=85', guardrails: 'coverage>=80' }).cycle;
    const closed = closeCycle(db, two.id, { evaluation: 'score=9;coverage=70', verdict: 'keep' }).cycle;
    assert.equal(closed.guardrail_violation, 1);
    assert.equal(closed.stop_reason, 'guardrail_violation');
  } finally {
    db.close();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory, openHistory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { queryOverview } from '../../src/aks/ui-overview.mjs';

function sandbox(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-ui-overview-'));
  const p = paths({ home });
  const memory = openMemory({ p });
  const history = openHistory({ p });
  t.after(() => {
    history.close();
    memory.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  return { memory, history, overview: (query) => queryOverview(p, new URLSearchParams(query)) };
}

test('overview groups local dates by creation and orders recent entries by last activity', (t) => {
  const today = new Date(2026, 2, 10, 0, 0, 0).getTime();
  t.mock.timers.enable({ apis: ['Date'], now: today + 3600000 });
  const { memory, history, overview } = sandbox(t);
  const start = new Date(2026, 2, 4, 0, 0, 0).getTime();
  memory.exec(`
    INSERT INTO projects(id, code, name, created_at, last_seen) VALUES
      ('p_a','AAA','Alpha',1,1), ('p_b','BBB','Beta',1,1);
    INSERT INTO tasks(id, project_id, number, description, status, created_at, updated_at) VALUES
      ('AAA-1','p_a',1,'Earlier','done',${start - 1},${today + 1}),
      ('AAA-2','p_a',2,'Current','blocked',${start},${today + 2}),
      ('BBB-1','p_b',1,'Elsewhere','done',${today},${today});
    INSERT INTO memories(scope, project_id, type, key, title, body, status, channel, hash, created_at, updated_at) VALUES
      ('project','p_a','fact','a','Entry','x','active','shared','a',${today - 1},${today + 4}),
      ('project','p_a','fact','b','Idea','x','proposed','handoff','b',${today},${today + 3}),
      ('project','p_a','fact','c','Secret','x','active','private','c',${today},${today + 6}),
      ('global',NULL,'fact','d','Global','x','active','shared','d',${today},${today});
  `);
  history.exec(`
    INSERT INTO sessions(id, project_id, agent, title, started_at, ended_at, created_at) VALUES
      ('session-a','p_a','codex','First',${start},${today + 5},${today}),
      ('session-b','p_b','codex',NULL,NULL,NULL,${today});
  `);
  const scoped = overview('project=aaa&days=7');
  assert.deepEqual(scoped, overview('project=p_a&days=7'));
  assert.deepEqual(scoped.totals, { projects: 1, tasks: 2, memories: 1, sessions: 1, proposed: 1 });
  assert.deepEqual(scoped.taskStatuses, { done: 1, blocked: 1 });
  assert.equal(scoped.days, 7);
  assert.equal(scoped.series.length, 7);
  assert.deepEqual(scoped.series[0], { date: '2026-03-04', tasks: 1, sessions: 1, memories: 0 });
  assert.deepEqual(scoped.series[5], { date: '2026-03-09', tasks: 0, sessions: 0, memories: 1 });
  assert.deepEqual(scoped.series[6], { date: '2026-03-10', tasks: 0, sessions: 0, memories: 0 });
  assert.deepEqual(scoped.recent.map((row) => row.id), ['session-a', 1, 2, 'AAA-2', 'AAA-1']);
  assert.deepEqual(scoped.recent[0], {
    kind: 'session', id: 'session-a', agent: 'codex', title: 'First', at: today + 5,
    project_code: 'AAA', project_name: 'Alpha', status: null,
  });
  const all = overview('project=all&days=7');
  assert.deepEqual(all.totals, { projects: 2, tasks: 3, memories: 2, sessions: 2, proposed: 1 });
  assert.deepEqual(all.series.at(-1), { date: '2026-03-10', tasks: 1, sessions: 1, memories: 1 });
  assert.ok(!all.recent.some((row) => row.title === 'Secret'));
  const unknown = overview('project=MISSING');
  assert.deepEqual(unknown.totals, { projects: 0, tasks: 0, memories: 0, sessions: 0, proposed: 0 });
  assert.deepEqual(unknown.recent, []);
});

test('overview fills empty periods, limits input windows and caps recent entries', (t) => {
  const { history, overview } = sandbox(t);
  for (const days of [7, 14, 30, 90]) {
    const data = overview(`days=${days}`);
    assert.equal(data.series.length, days);
    assert.ok(data.series.every((row) => row.tasks + row.memories + row.sessions === 0));
  }
  assert.equal(overview('days=999999').days, 14);
  const insert = history.prepare('INSERT INTO sessions(id, agent, created_at) VALUES (?, ?, ?)');
  for (let i = 0; i < 15; i++) insert.run(`s${i}`, 'codex', i);
  const data = overview();
  assert.equal(data.totals.sessions, 15);
  assert.equal(data.recent.length, 12);
  assert.equal(data.recent.at(-1).id, 's3');
});

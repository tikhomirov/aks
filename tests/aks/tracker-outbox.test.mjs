import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { enqueueTrackerEvent } from '../../src/aks/integrations/outbox.mjs';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { currentProject } from '../../src/aks/project.mjs';
import { recordTest, setTaskStatus, startTask } from '../../src/aks/tasks.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-outbox-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'outbox-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  const run = (args, { cwd = project, env: extra = {} } = {}) => spawnSync(process.execPath, [bin, ...args], { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = () => {
    json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    json(['project', 'init', '--code', 'TRK', '--skills', 'none']);
  };
  const addTracker = (name = 'jira-main') => {
    const result = run([
      'tracker', 'add',
      '--provider', 'jira',
      '--name', name,
      '--url', 'https://jira.example.com',
      '--auth', 'pat',
      '--secret-env', 'JIRA_PAT',
    ]);
    assert.equal(result.status, 0, result.stderr);
    return result;
  };
  const bind = ({ tracker = 'jira-main', external = 'EXT', projectCode = 'TRK', direction = 'push' } = {}) => (
    json(['tracker', 'bind', '--tracker', tracker, '--external', external, '--project', projectCode, '--direction', direction])
  );
  const openDb = () => new DatabaseSync(path.join(aksHome, 'data/aks.db'));
  const openAksDb = () => openMemory({ p: paths({ home: aksHome }) });
  return { root, home, aksHome, project, env, run, json, init, addTracker, bind, openDb, openAksDb, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function outboxRows(db) {
  return db.prepare('SELECT * FROM tracker_outbox ORDER BY id').all();
}

function taskRow(db, id = 'TRK-1') {
  return db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
}

test('task start enqueues exactly one create_issue', () => {
  const s = sandbox();
  try {
    s.init();
    s.addTracker();
    s.bind();
    const started = s.run(['task', 'start', 'first task', '--tag', 'docs']);
    assert.equal(started.status, 0, started.stderr);

    const db = s.openDb();
    let rows;
    try {
      rows = outboxRows(db);
    } finally {
      db.close();
    }
    assert.equal(rows.length, 1, 'exactly one outbox row expected');
    const row = rows[0];
    assert.equal(row.operation, 'create_issue');
    assert.equal(row.dedupe_key, 'create:TRK-1');
    assert.equal(row.task_id, 'TRK-1');
    assert.equal(row.status, 'pending');
    assert.equal(row.attempts, 0);
    assert.ok(row.available_at > 0);
    assert.equal(row.created_at, row.available_at);
    assert.equal(row.updated_at, row.created_at);
    const payload = JSON.parse(row.payload);
    assert.equal(payload.summary, 'first task');
    assert.equal(payload.status, 'in_progress');
    assert.equal(payload.projectKey, 'EXT');
    assert.ok(payload.labels.includes('aks'), JSON.stringify(payload.labels));
    assert.ok(payload.labels.includes('aks-TRK-1'), JSON.stringify(payload.labels));

    const dbMemory = s.openAksDb();
    try {
      const project = currentProject(dbMemory, { cwd: s.project });
      const again = startTask(dbMemory, { project, taskId: 'TRK-1' });
      assert.equal(again.id, 'TRK-1');
    } finally {
      dbMemory.close();
    }
    const replay = s.run(['task', 'start', 'TRK-1']);
    assert.equal(replay.status, 0, replay.stderr);

    const db2 = s.openDb();
    try {
      assert.equal(outboxRows(db2).length, 1, 'repeat start must not duplicate create_issue');
    } finally {
      db2.close();
    }
  } finally {
    s.cleanup();
  }
});

test('no binding leaves no outbox row', () => {
  const s = sandbox();
  try {
    s.init();
    const started = s.run(['task', 'start', 'unbound task', '--tag', 'docs']);
    assert.equal(started.status, 0, started.stderr);
    const db = s.openDb();
    try {
      assert.equal(outboxRows(db).length, 0);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('duplicate events collapse', () => {
  const s = sandbox();
  try {
    s.init();
    const started = s.run(['task', 'start', 'duplicate task', '--tag', 'docs']);
    assert.equal(started.status, 0, started.stderr);
    s.addTracker();
    s.bind();

    const db = s.openAksDb();
    try {
      const task = taskRow(db);
      const first = enqueueTrackerEvent(db, task, 'created', { to: 'in_progress', now: 1700000000000 });
      const second = enqueueTrackerEvent(db, task, 'created', { to: 'in_progress', now: 1700000001111 });
      assert.equal(first.length, 1);
      assert.equal(second.length, 0);
      const rows = outboxRows(db);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].operation, 'create_issue');
      assert.equal(rows[0].dedupe_key, 'create:TRK-1');
      assert.equal(rows[0].available_at, 1700000000000);
      assert.equal(rows[0].created_at, 1700000000000);
      assert.equal(rows[0].updated_at, 1700000000000);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('transaction rollback leaves no outbox row', () => {
  const s = sandbox();
  try {
    s.init();
    s.addTracker();
    s.bind();
    const db = s.openAksDb();
    try {
      const project = currentProject(db, { cwd: s.project });
      db.exec(`CREATE TRIGGER rollback_guard BEFORE INSERT ON task_operations
        WHEN NEW.id = 'rollback-op'
        BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
      assert.throws(
        () => startTask(db, { project, description: 'rolled back task', tags: ['docs'], operationId: 'rollback-op' }),
        /boom/i,
      );
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM tasks WHERE id = 'TRK-1'").get().count, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM task_events').get().count, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM tracker_outbox').get().count, 0);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('status transition enqueues transition with stable dedupe key', () => {
  const s = sandbox();
  try {
    s.init();
    s.addTracker();
    s.bind();
    assert.equal(s.run(['task', 'start', 'transition task', '--tag', 'docs']).status, 0);
    const db = s.openAksDb();
    try {
      const project = currentProject(db, { cwd: s.project });
      setTaskStatus(db, { project, taskId: 'TRK-1', status: 'blocked', note: 'waiting for answer' });
      setTaskStatus(db, { project, taskId: 'TRK-1', status: 'in_progress' });
      const transitions = db.prepare("SELECT * FROM tracker_outbox WHERE operation = 'transition' ORDER BY id").all();
      assert.equal(transitions.length, 2);
      assert.match(transitions[0].dedupe_key, /^transition:TRK-1:event:\d+$/);
      assert.deepEqual(JSON.parse(transitions[0].payload).from, 'in_progress');
      assert.equal(JSON.parse(transitions[0].payload).to, 'blocked');
      assert.match(transitions[1].dedupe_key, /^transition:TRK-1:event:\d+$/);
      assert.notEqual(transitions[1].dedupe_key, transitions[0].dedupe_key);
      const comments = db.prepare("SELECT * FROM tracker_outbox WHERE operation = 'comment'").all();
      assert.equal(comments.length, 1);
      assert.match(JSON.parse(comments[0].payload).note, /waiting for answer/);
      assert.match(comments[0].dedupe_key, /^comment:TRK-1:\d+$/);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('repeated transition cycle creates one operation per event, replay of same event dedupes', () => {
  const s = sandbox();
  try {
    s.init();
    s.addTracker();
    s.bind();
    assert.equal(s.run(['task', 'start', 'cycle task', '--tag', 'docs']).status, 0);
    const db = s.openAksDb();
    try {
      const project = currentProject(db, { cwd: s.project });
      setTaskStatus(db, { project, taskId: 'TRK-1', status: 'blocked', note: 'wait' });
      setTaskStatus(db, { project, taskId: 'TRK-1', status: 'in_progress' });
      setTaskStatus(db, { project, taskId: 'TRK-1', status: 'blocked', note: 'wait again' });
      const transitions = db.prepare("SELECT * FROM tracker_outbox WHERE operation = 'transition' ORDER BY id").all();
      assert.equal(transitions.length, 3, 'blocked cycle must produce three transition operations');
      assert.deepEqual(
        transitions.map((row) => JSON.parse(row.payload).to),
        ['blocked', 'in_progress', 'blocked'],
      );
      for (const row of transitions) assert.match(row.dedupe_key, /^transition:TRK-1:event:\d+$/);
      assert.equal(new Set(transitions.map((row) => row.dedupe_key)).size, 3);
      // Replay processing of the first blocked event (same eventId) must not add a fourth.
      const firstEvent = db.prepare("SELECT * FROM task_events WHERE action = 'status:blocked' ORDER BY id ASC LIMIT 1").get();
      const task = taskRow(db);
      const replay = enqueueTrackerEvent(db, task, 'status:blocked', {
        from: 'in_progress', to: 'blocked', eventId: firstEvent.id,
      });
      assert.equal(replay.length, 0);
      assert.equal(db.prepare("SELECT * FROM tracker_outbox WHERE operation = 'transition'").all().length, 3);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('update_fields is skipped when payload is unchanged', () => {
  const s = sandbox();
  try {
    s.init();
    s.addTracker();
    s.bind();
    assert.equal(s.run(['task', 'start', 'initial summary', '--tag', 'docs']).status, 0);
    const db = s.openAksDb();
    try {
      let task = taskRow(db);
      assert.equal(enqueueTrackerEvent(db, task, 'updated').length, 0, 'same fields as create_issue must not enqueue');

      db.prepare("UPDATE tasks SET description = 'renamed summary' WHERE id = 'TRK-1'").run();
      task = taskRow(db);
      assert.equal(enqueueTrackerEvent(db, task, 'updated').length, 1);
      assert.equal(enqueueTrackerEvent(db, task, 'updated').length, 0, 'same payload must not enqueue twice');

      const updates = db.prepare("SELECT * FROM tracker_outbox WHERE operation = 'update_fields' ORDER BY id").all();
      assert.equal(updates.length, 1);
      assert.match(updates[0].dedupe_key, /^update_fields:TRK-1:[a-f0-9]+$/);
      const payload = JSON.parse(updates[0].payload);
      assert.equal(payload.summary, 'renamed summary');
      assert.ok(payload.labels.includes('aks-TRK-1'), JSON.stringify(payload.labels));

      db.prepare("UPDATE tasks SET description = 'second rename' WHERE id = 'TRK-1'").run();
      task = taskRow(db);
      assert.equal(enqueueTrackerEvent(db, task, 'updated').length, 1);
      const second = db.prepare("SELECT * FROM tracker_outbox WHERE operation = 'update_fields' ORDER BY id DESC LIMIT 1").get();
      assert.notEqual(second.dedupe_key, updates[0].dedupe_key);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('test events enqueue a comment with the event id', () => {
  const s = sandbox();
  try {
    s.init();
    s.run(['task', 'start', 'comment task', '--tag', 'docs']);
    s.addTracker();
    s.bind();
    const db = s.openAksDb();
    try {
      const project = currentProject(db, { cwd: s.project });
      recordTest(db, { project, taskId: 'TRK-1', name: 'outbox unit', status: 'failing', type: 'unit' });
      const event = db.prepare("SELECT * FROM task_events WHERE action = 'test:failing' ORDER BY id DESC LIMIT 1").get();
      const comments = db.prepare("SELECT * FROM tracker_outbox WHERE operation = 'comment' ORDER BY id").all();
      assert.equal(comments.length, 1);
      assert.equal(comments[0].dedupe_key, `comment:TRK-1:${event.id}`);
      const payload = JSON.parse(comments[0].payload);
      assert.match(payload.note, /outbox unit/);
      assert.equal(payload.action, 'test:failing');
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('pull and off bindings do not enqueue', () => {
  const s = sandbox();
  try {
    s.init();
    s.addTracker();
    s.bind({ direction: 'pull' });
    assert.equal(s.run(['task', 'start', 'pulled task', '--tag', 'docs']).status, 0);
    const db = s.openAksDb();
    try {
      const task = taskRow(db);
      assert.equal(enqueueTrackerEvent(db, task, 'created', { to: 'in_progress' }).length, 0);
      db.prepare("UPDATE tracker_projects SET direction = 'off'").run();
      assert.equal(enqueueTrackerEvent(db, task, 'created', { to: 'in_progress' }).length, 0);
      assert.equal(outboxRows(db).length, 0);
      db.prepare("UPDATE tracker_projects SET direction = 'both'").run();
      assert.equal(enqueueTrackerEvent(db, task, 'created', { to: 'in_progress' }).length, 1);
      assert.equal(outboxRows(db).length, 1);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('existing link skips create_issue and transition carries link_id', () => {
  const s = sandbox();
  try {
    s.init();
    s.addTracker();
    s.bind();
    assert.equal(s.run(['task', 'start', 'linked task', '--tag', 'docs']).status, 0);
    const db = s.openAksDb();
    try {
      const binding = db.prepare('SELECT * FROM tracker_projects ORDER BY id LIMIT 1').get();
      const now = Date.now();
      db.prepare(`INSERT INTO task_tracker_links(task_id, tracker_project_id, external_id, external_key, external_url, sync_state, created_at, updated_at)
        VALUES('TRK-1', ?, '10001', 'EXT-1', 'https://jira.example.com/browse/EXT-1', 'linked', ?, ?)`)
        .run(binding.id, now, now);
      let task = taskRow(db);
      assert.equal(enqueueTrackerEvent(db, task, 'status:blocked', { from: 'in_progress', to: 'blocked' }).length, 1);
      assert.equal(enqueueTrackerEvent(db, task, 'status:blocked', { from: 'in_progress', to: 'blocked' }).length, 0);
      const transition = db.prepare("SELECT * FROM tracker_outbox WHERE operation = 'transition'").get();
      assert.equal(transition.link_id, db.prepare("SELECT id FROM task_tracker_links WHERE task_id = 'TRK-1'").get().id);
      db.prepare('DELETE FROM tracker_outbox').run();
      task = taskRow(db);
      assert.equal(enqueueTrackerEvent(db, task, 'started', { from: 'planned', to: 'in_progress' }).length, 0);
      assert.equal(outboxRows(db).length, 0);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('outbox module does not import tasks.mjs', () => {
  const source = fs.readFileSync(new URL('../../src/aks/integrations/outbox.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from\s+['"][^'"]*tasks\.mjs['"]/);
  assert.doesNotMatch(source, /import\s*\(\s*['"][^'"]*tasks\.mjs['"]/);
});

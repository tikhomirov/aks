import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory, openHistory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { queryIntegrations } from '../../src/aks/ui-integrations.mjs';

function sandbox(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-ui-integrations-'));
  const p = paths({ home });
  const memory = openMemory({ p });
  const history = openHistory({ p });
  t.after(() => {
    history.close();
    memory.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const query = (project) => queryIntegrations(p, new URLSearchParams(project ? { project } : {}));
  return { memory, history, query };
}

function seed(memory, history) {
  memory.exec(`
    INSERT INTO projects(id, code, name, created_at, last_seen) VALUES
      ('p_a','AAA','Alpha',1,1), ('p_b','BBB','Beta',1,1);
    INSERT INTO tasks(id, project_id, number, description, created_at, updated_at) VALUES
      ('AAA-1','p_a',1,'private-description',1,2), ('BBB-1','p_b',1,'private-description',1,3);
    INSERT INTO tracker_accounts(id, provider, name, base_url, auth_kind, secret_ref, config, status, created_at, updated_at) VALUES
      ('j1','jira','private-name','https://private-url','pat','private-key','private-config','active',1,2),
      ('g1','github','private-name','https://private-url','pat','private-key','private-config','disabled',1,2),
      ('c1','confluence','private-name','https://private-url','pat','private-key','private-config','active',1,2),
      ('unbound','jira','private-name','https://private-url','pat','private-key','private-config','active',1,2);
    INSERT INTO tracker_projects(id, tracker_id, project_id, external_project_id, external_project_key, direction,
        config, cursor, last_error, last_sync_at, created_at, updated_at) VALUES
      (1,'j1','p_a','private-id','PRO','both','private-config','private-cursor','private-error',9,1,2),
      (2,'g1','p_b','org/repo',NULL,'push','private-config','private-cursor',NULL,NULL,1,2),
      (3,'c1','p_a','DOC','DOC','off','private-config','private-cursor',NULL,NULL,1,2);
    INSERT INTO task_tracker_links(id, task_id, tracker_project_id, external_id, external_key, created_at, updated_at) VALUES
      (1,'AAA-1',1,'private-id','private-key',1,2), (2,'BBB-1',2,'private-id','private-key',1,2);
    INSERT INTO doc_links(tracker_project_id, kind, source_path, external_id) VALUES
      (3,'report','private-path','private-id');
    INSERT INTO tracker_outbox(tracker_project_id, task_id, operation, status, attempts, last_error, dedupe_key,
        payload, available_at, created_at, updated_at) VALUES
      (1,'AAA-1','transition','failed',2,'private-error','private-key','private-payload',3,2,7),
      (2,'BBB-1','create_issue','done',1,NULL,'private-key','private-payload',3,2,8);
    INSERT INTO tracker_conflicts(link_id, field, type, status, local_value, remote_value, note, created_at) VALUES
      (1,'status','remote_closed','open','private-local','private-remote','private-note',2),
      (1,'status','remote_closed','resolved','private-local','private-remote','private-note',4),
      (2,'description','diverged','open','private-local','private-remote','private-note',5);
  `);
  history.exec(`
    INSERT INTO sessions(id, agent, project_id, title, started_at, ended_at, created_at) VALUES
      ('s1','bb','p_a','private-title',2,NULL,3),
      ('s2','bb','p_b','private-title',4,15,5),
      ('s3','codex','p_a','private-title',NULL,NULL,8);
    INSERT INTO turns(session_id, agent, project_id, role, text, ts, hash) VALUES
      ('s1','bb','p_a','user','private-text',12,'private-hash');
  `);
}

test('integrations reports local bindings, queue, open conflicts and history without private data', (t) => {
  const { memory, history, query } = sandbox(t);
  seed(memory, history);
  const all = query('all');
  assert.deepEqual(all, query());
  assert.doesNotMatch(JSON.stringify(all), /private-|secret_ref|payload|base_url|config|last_error/);
  assert.equal(all.accounts.length, 4);
  assert.equal(all.bindings.length, 3);
  assert.equal(all.bindings.find((row) => row.provider === 'github').external_key, 'org/repo');
  assert.equal(all.bindings.find((row) => row.provider === 'github').status, 'disabled');
  assert.equal(all.conflictCount, 2);
  assert.deepEqual(all.agents.find((row) => row.agent === 'bb'), { agent: 'bb', sessions: 2, last_activity: 15 });
  const scoped = query('aaa');
  assert.deepEqual(scoped, query('p_a'));
  assert.deepEqual(scoped.accounts.map((row) => row.id).sort(), ['c1', 'j1']);
  assert.equal(scoped.bindings.length, 2);
  assert.deepEqual(scoped.bindings.find((row) => row.provider === 'jira'), {
    id: 1, tracker_id: 'j1', provider: 'jira', project_code: 'AAA', project_name: 'Alpha',
    external_key: 'PRO', direction: 'both', status: 'active', last_sync_at: 9, has_error: true, links: 1,
  });
  const docs = scoped.bindings.find((row) => row.provider === 'confluence');
  assert.equal(docs.links, 1);
  assert.equal(docs.has_error, false);
  assert.deepEqual(scoped.queue, { pending: 0, running: 0, done: 0, failed: 1, dead: 0 });
  assert.deepEqual(scoped.recent, [{
    id: 1, binding_id: 1, provider: 'jira', project_code: 'AAA', task_id: 'AAA-1',
    operation: 'transition', status: 'failed', attempts: 2, updated_at: 7,
  }]);
  assert.equal(scoped.conflictCount, 1);
  assert.deepEqual(scoped.conflicts, [{
    id: 1, binding_id: 1, provider: 'jira', project_code: 'AAA', task_id: 'AAA-1',
    field: 'status', type: 'remote_closed', created_at: 2,
  }]);
  assert.deepEqual(scoped.agents, [
    { agent: 'bb', sessions: 1, last_activity: 12 },
    { agent: 'codex', sessions: 1, last_activity: 8 },
  ]);
});

test('integrations empty projects never fall back to all and row limits do not truncate totals', (t) => {
  const { memory, history, query } = sandbox(t);
  const empty = query();
  assert.deepEqual(empty, {
    accounts: [], bindings: [], queue: { pending: 0, running: 0, done: 0, failed: 0, dead: 0 },
    recent: [], conflictCount: 0, conflicts: [], agents: [],
  });
  seed(memory, history);
  assert.deepEqual(query('UNKNOWN'), empty);
  const enqueue = memory.prepare(`INSERT INTO tracker_outbox(tracker_project_id, operation, dedupe_key, payload,
    available_at, created_at, updated_at) VALUES (1,'comment',?,'private-payload',1,1,?)`);
  const conflict = memory.prepare("INSERT INTO tracker_conflicts(link_id,field,created_at) VALUES(1,'description',?)");
  for (let i = 0; i < 21; i++) {
    enqueue.run(String(i), i + 10);
    conflict.run(i + 10);
  }
  memory.exec("UPDATE tracker_projects SET external_project_key = 'https://user:private-pass@example.com/' WHERE id = 1");
  const scoped = query('AAA');
  assert.doesNotMatch(JSON.stringify(scoped), /private-/);
  assert.equal(scoped.queue.pending, 21);
  assert.equal(scoped.conflictCount, 22);
  assert.equal(scoped.recent.length, 20);
  assert.equal(scoped.recent[0].updated_at, 30);
  assert.equal(scoped.conflicts.length, 20);
  assert.equal(scoped.conflicts[0].created_at, 30);
});

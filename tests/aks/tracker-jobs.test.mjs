import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { addTrackerAccount, bindTrackerProject } from '../../src/aks/integrations/tracker.mjs';
import { runQueuedTrackerSyncJob, runQueuedTrackerSyncJobs } from '../../src/aks/integrations/sync.mjs';
import { JOBS } from '../../src/aks/timers.mjs';

const T0 = 1_700_000_000_000;
const TOKEN = 'pat-secret-value-xyz';

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-jobs-'));
  const aksHome = path.join(root, 'aks');
  const projectDir = path.join(root, 'project');
  fs.mkdirSync(projectDir, { recursive: true });
  const p = paths({ home: aksHome });
  const db = openMemory({ p });
  db.prepare('INSERT INTO projects(id, path, name, code, created_at, last_seen) VALUES(?,?,?,?,?,?)')
    .run('p_test', projectDir, 'Jobs Demo', 'TRK', T0, T0);
  db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, created_at, updated_at)
    VALUES('TRK-1','p_test',1,'job task','in_progress','[]',?,?)`).run(T0, T0);
  addTrackerAccount(db, { id: 'jira-main', provider: 'jira', baseUrl: 'https://jira.example.com', authKind: 'pat', secretRef: 'JIRA_PAT' });
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get('p_test');
  const bound = bindTrackerProject(db, { trackerId: 'jira-main', project, externalProjectKey: 'EXT', direction: 'both' });
  const binding = db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(bound.binding.id);
  const link = db.prepare(`INSERT INTO task_tracker_links(task_id, tracker_project_id, external_id, external_key, external_url, sync_state, created_at, updated_at)
    VALUES('TRK-1',?,'10001','EXT-7','https://jira.example.com/browse/EXT-7','linked',?,?)`).run(binding.id, T0, T0);
  db.prepare(`INSERT INTO tracker_outbox(tracker_project_id, task_id, link_id, operation, dedupe_key, payload, status, attempts, available_at, created_at, updated_at)
    VALUES(?,?,?,'update_fields','update_fields:TRK-1:x',?,'pending',0,?,?,?)`)
    .run(binding.id, 'TRK-1', Number(link.lastInsertRowid), JSON.stringify({ taskId: 'TRK-1', summary: 'job task', labels: ['aks'] }), T0, T0, T0);
  return {
    root, p, db, project, binding,
    env: { ...process.env, JIRA_PAT: TOKEN },
    cleanup() { try { db.close(); } catch { /* closed */ } fs.rmSync(root, { recursive: true, force: true }); },
  };
}

function queueJob(s, stats) {
  const info = s.db.prepare(`INSERT INTO jobs(kind, status, started_at, finished_at, stats, error)
    VALUES('aks-tracker-sync','queued',?,NULL,?,NULL)`).run(T0, JSON.stringify({ queued: true, ...stats }));
  return Number(info.lastInsertRowid);
}

function okFetch(calls) {
  return async (url, init = {}) => {
    calls.push({ url: String(url), method: String(init.method ?? 'GET') });
    return new Response(null, { status: 204 });
  };
}

test('queued tracker sync job is claimed once and finished with result in same job row', async () => {
  const s = sandbox();
  try {
    const jobId = queueJob(s, { project: 'TRK', direction: 'push', limit: 20, dryRun: false });
    const calls = [];
    const deps = { p: s.p, env: s.env, fetchImpl: okFetch(calls), now: () => T0 + 1000 };
    const [a, b] = await Promise.all([
      runQueuedTrackerSyncJob(s.db, jobId, deps),
      runQueuedTrackerSyncJob(s.db, jobId, deps),
    ]);
    const outcomes = [a, b].map((r) => r.status).sort();
    assert.deepEqual(outcomes, ['ok', 'skipped']);
    const job = s.db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
    assert.equal(job.status, 'ok');
    assert.equal(job.error, null);
    const stats = JSON.parse(job.stats);
    assert.equal(stats.result.done, 1);
    assert.equal(stats.direction, 'push');
    assert.equal(stats.project, 'TRK');
    assert.equal(s.db.prepare("SELECT status FROM tracker_outbox").get().status, 'done');
    assert.ok(calls.length >= 1, 'worker must call Jira');
    assert.ok(!JSON.stringify(job).includes(TOKEN), 'job row must not contain secret');
  } finally { s.cleanup(); }
});

test('queued job recovers after restart claim and dry-run writes nothing to Jira', async () => {
  const s = sandbox();
  try {
    const jobId = queueJob(s, { project: 'TRK', direction: 'push', limit: 20, dryRun: true });
    let calls = 0;
    const result = await runQueuedTrackerSyncJob(s.db, jobId, {
      p: s.p, env: s.env, now: () => T0 + 1000,
      fetchImpl: async () => { calls += 1; return new Response(null, { status: 204 }); },
    });
    assert.equal(result.status, 'ok');
    assert.equal(calls, 0, 'dry-run must not call Jira');
    assert.equal(s.db.prepare("SELECT status FROM tracker_outbox").get().status, 'pending');
    const job = s.db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
    assert.equal(JSON.parse(job.stats).result.dryRun, true);
  } finally { s.cleanup(); }
});

test('queued job failure is stored redacted in same job', async () => {
  const s = sandbox();
  try {
    const jobId = queueJob(s, { project: 'NOPE', direction: 'push', limit: 20, dryRun: false });
    const result = await runQueuedTrackerSyncJob(s.db, jobId, { p: s.p, env: s.env, now: () => T0 + 1000, fetchImpl: okFetch([]) });
    assert.equal(result.status, 'error');
    const job = s.db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
    assert.equal(job.status, 'error');
    assert.match(job.error, /NOPE|not found/i);
    assert.ok(!String(job.error).includes(TOKEN));
  } finally { s.cleanup(); }
});

test('drain processes queued jobs; timer sync is explicit both with drain', async () => {
  const timer = JOBS.find((job) => job.name === 'aks-tracker-sync');
  assert.match(timer.command, /--direction both/);
  assert.match(timer.command, /--drain-jobs/);
  const s = sandbox();
  try {
    const jobId = queueJob(s, { project: 'TRK', direction: 'push', limit: 20, dryRun: false });
    const drained = await runQueuedTrackerSyncJobs(s.db, { p: s.p, env: s.env, fetchImpl: okFetch([]), now: () => T0 + 1000 });
    assert.equal(drained.processed, 1);
    assert.equal(s.db.prepare('SELECT status FROM jobs WHERE id = ?').get(jobId).status, 'ok');
  } finally { s.cleanup(); }
});

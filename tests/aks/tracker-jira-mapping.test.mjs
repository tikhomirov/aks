import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildIssuePayload,
  buildLabels,
  normalizeJiraError,
  resolvePullStatus,
  resolvePushStatus,
  resolveTransitionId,
} from '../../src/aks/integrations/mapping.mjs';

test('resolvePushStatus maps AKS defaults from AKS-22 5.8', () => {
  assert.deepEqual(resolvePushStatus({}, 'planned'), { status: 'To Do', resolution: null });
  assert.deepEqual(resolvePushStatus({}, 'in_progress'), { status: 'In Progress', resolution: null });
  assert.deepEqual(resolvePushStatus({}, 'blocked'), { status: 'Blocked', resolution: null });
  assert.deepEqual(resolvePushStatus({}, 'done'), { status: 'Done', resolution: 'Done' });
  assert.deepEqual(resolvePushStatus({}, 'not_done'), { status: 'Done', resolution: "Won't Do" });
  assert.deepEqual(resolvePushStatus({}, 'cancelled'), { status: 'Done', resolution: "Won't Do" });
  assert.throws(() => resolvePushStatus({}, 'unknown'), /Unknown AKS status/i);
});

test('resolvePushStatus honours configured push status and resolutions', () => {
  const config = {
    status: {
      push: { in_progress: 'Doing' },
      resolutions: { done: 'Fixed' },
    },
  };
  assert.deepEqual(resolvePushStatus(config, 'in_progress'), { status: 'Doing', resolution: null });
  assert.deepEqual(resolvePushStatus(config, 'done'), { status: 'Done', resolution: 'Fixed' });

  const objectForm = {
    status: { push: { blocked: { status: 'On Hold', resolution: 'Blocked' } } },
  };
  assert.deepEqual(resolvePushStatus(objectForm, 'blocked'), { status: 'On Hold', resolution: 'Blocked' });
});

test('resolvePullStatus maps Jira names and status categories', () => {
  assert.equal(resolvePullStatus({}, 'To Do'), 'planned');
  assert.equal(resolvePullStatus({}, 'In Progress'), 'in_progress');
  assert.equal(resolvePullStatus({}, 'Blocked'), 'blocked');
  assert.equal(resolvePullStatus({}, 'Done'), 'done');
  assert.equal(resolvePullStatus({}, 'Unknown'), null);

  assert.equal(resolvePullStatus({}, 'Unknown', 'new'), 'planned');
  assert.equal(resolvePullStatus({}, 'Unknown', 'indeterminate'), 'in_progress');
  assert.equal(resolvePullStatus({}, 'Unknown', 'done'), 'done');

  const config = { status: { pull: { Review: 'in_progress' } } };
  assert.equal(resolvePullStatus(config, 'Review'), 'in_progress');
});

test('resolveTransitionId reads status transitions by AKS or Jira name', () => {
  assert.equal(resolveTransitionId({ transitions: { in_progress: '21' } }, 'in_progress'), '21');
  assert.equal(resolveTransitionId({ status: { transitions: { 'In Progress': 21 } } }, 'In Progress'), '21');
  assert.equal(resolveTransitionId({}, 'In Progress'), null);
});

test('buildLabels normalizes Jira labels and dedupes', () => {
  const labels = buildLabels({
    projectCode: 'AKS',
    taskNumber: 29,
    tags: ['needs review', 'aks', 'bug!'],
    kind: 'code',
    extra: ['aks-AKS-29'],
  });
  assert.deepEqual(labels, ['aks', 'aks-AKS-29', 'needs-review', 'bug', 'code']);
});

test('buildIssuePayload builds the summary, AKS block, type and labels', () => {
  const payload = buildIssuePayload({
    task: {
      id: 'AKS-29',
      description: 'T-07: Jira adapter REST v2',
      status: 'in_progress',
      role: 'implementer',
      tags: ['code'],
    },
    config: { project: 'PROJ', issue_type: 'Task', labels: ['tracker'] },
  });

  assert.equal(payload.projectKey, 'PROJ');
  assert.equal(payload.summary, 'T-07: Jira adapter REST v2');
  assert.match(payload.description, /^AKS: AKS-29$/m);
  assert.match(payload.description, /^Status: in_progress$/m);
  assert.equal(payload.issueType, 'Task');
  assert.deepEqual(payload.labels, ['aks', 'aks-AKS-29', 'tracker', 'code', 'implementer']);

  const long = buildIssuePayload({
    task: { id: 'AKS-29', description: 'x'.repeat(300) },
    config: { project: 'PROJ' },
  });
  assert.equal(long.summary.length, 255);
  assert.equal(long.issueType, 'Task');
});

test('normalizeJiraError maps HTTP statuses to readable text and keeps the token out', () => {
  const expected = [
    [400, /bad request/i],
    [401, /authentication failed/i],
    [403, /access denied/i],
    [404, /not found/i],
  ];
  for (const [status, pattern] of expected) {
    const original = Object.assign(new Error(`GET ${'https://jira.example.com'}/rest/api/2/issue/PROJ-7 failed: ${status}`), { status });
    const normalized = normalizeJiraError(original);
    assert.equal(normalized.status, status);
    assert.match(normalized.message, pattern);
    assert.ok(!normalized.message.includes('pat-token-value-abcdef'));
  }

  const plain = new Error('validation failed');
  assert.equal(normalizeJiraError(plain), plain);
});

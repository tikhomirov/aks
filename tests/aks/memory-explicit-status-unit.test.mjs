import assert from 'node:assert/strict';
import test from 'node:test';
import { assertProposedStatus, isArchivedStatus } from '../../src/aks/modules/memory/explicit-status.mjs';

const statuses = Object.freeze(['proposed', 'active', 'archived', 'disputed', 'stale', 'superseded']);
const invalid = Object.freeze([null, undefined, '', 'unknown', 'rejected', 0, '0', false, {}, ['proposed'], ['archived']]);
const variants = Object.freeze(['PROPOSED', 'Proposed', ' proposed', 'proposed ', '\tproposed\n', 'ARCHIVED', 'Archived', ' archived', 'archived ', '\tarchived\n']);
const reject = status => assert.throws(() => assertProposedStatus(status), {
  name: 'Error', message: 'Memory must be proposed to resolve',
});

test('M4a permits only proposed among canonical statuses', () => {
  assert.equal(assertProposedStatus('proposed'), undefined);
  for (const status of statuses.filter(value => value !== 'proposed')) reject(status);
});

test('M4a rejects missing, unknown, case and whitespace variants without coercion', () => {
  for (const status of [...invalid, ...variants]) reject(status);
});

test('M4b identifies only archived among canonical statuses', () => {
  for (const status of statuses) assert.equal(isArchivedStatus(status), status === 'archived');
});

test('M4b rejects missing, unknown, case and whitespace variants without coercion', () => {
  for (const status of [...invalid, ...variants]) assert.equal(isArchivedStatus(status), false);
});

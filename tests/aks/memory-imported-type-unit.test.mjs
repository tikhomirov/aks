import assert from 'node:assert/strict';
import test from 'node:test';
import { mapImportedMemoryType } from '../../src/aks/modules/memory/imported-type.mjs';

const types = Object.freeze(['preference', 'decision', 'fact', 'feedback', 'lesson', 'negative', 'rule', 'reference', 'state']);
const map = (value) => mapImportedMemoryType(value, types);

test('M2a preserves all nine canonical imported types case-insensitively', () => {
  for (const type of types) {
    assert.equal(map(type), type);
    assert.equal(map(type.toUpperCase()), type);
  }
  assert.equal(map('RuLe'), 'rule');
  assert.equal(map('StAtE'), 'state');
});

test('M2a preserves the three legacy imported type aliases', () => {
  for (const [value, expected] of [['correction', 'feedback'], ['user', 'preference'], ['project', 'decision']]) {
    assert.equal(map(value), expected);
    assert.equal(map(value.toUpperCase()), expected);
  }
  assert.equal(map('CoRrEcTiOn'), 'feedback');
  assert.equal(map('UsEr'), 'preference');
  assert.equal(map('PrOjEcT'), 'decision');
});

test('M2a falls back to fact for missing, unknown or numeric input', () => {
  for (const value of [null, undefined, '', 'not-a-type', 'unknown', 0, 42, '42']) {
    assert.equal(map(value), 'fact', String(value));
  }
});

test('M2a deliberately does not trim padded aliases or canonical types', () => {
  for (const raw of ['correction', 'user', 'project', 'rule', 'state']) {
    for (const padded of [' ' + raw, raw + ' ', ' ' + raw + ' ', '\t' + raw.toUpperCase() + '\n']) {
      assert.equal(map(padded), 'fact', JSON.stringify(padded));
    }
  }
  assert.equal(map(' '), 'fact');
  assert.equal(map('\t\n'), 'fact');
});

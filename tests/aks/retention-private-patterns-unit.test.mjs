import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact, redactDeep } from '../../src/aks/util.mjs';

test('redact applies configured privatePatterns regex and literal matches on top of built-in patterns', () => {
  const text = 'SECRET-12345 ACME-INTERNAL private_case sk-1234567890abcdefghijklmnopqrstuv';
  const result = redact(text, ['SECRET-[0-9]+', 'ACME-INTERNAL', '/PRIVATE[-_][a-z]+/i']);
  assert.doesNotMatch(result, /SECRET-12345/);
  assert.doesNotMatch(result, /ACME-INTERNAL/);
  assert.doesNotMatch(result, /private_case/);
  assert.doesNotMatch(result, /sk-1234567890/);
  assert.match(result, /\[REDACTED\]/);

  const metadata = redactDeep({ token: 'SECRET-999', nested: ['ACME-INTERNAL'] }, ['SECRET-[0-9]+', 'ACME-INTERNAL']);
  assert.deepEqual(metadata, { token: '[REDACTED]', nested: ['[REDACTED]'] });
});

test('redact without privatePatterns keeps built-in behavior and leaves custom text intact', () => {
  const result = redact('Custom CUSTOM-99999 and sk-1234567890abcdefghijklmnopqrstuv');
  assert.match(result, /CUSTOM-99999/);
  assert.doesNotMatch(result, /sk-1234567890/);
  assert.match(result, /\[REDACTED\]/);
});

test('redact supports RegExp objects and literal-only patterns with regex metacharacters', () => {
  const result = redact('token A+B and acme-42', [new RegExp('acme-\\d+', 'i'), 'A+B']);
  assert.doesNotMatch(result, /A\+B/);
  assert.doesNotMatch(result, /acme-42/i);
  assert.match(result, /\[REDACTED\]/);
});

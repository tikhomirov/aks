import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approxTokens, redact } from '../../src/aks/util.mjs';
import {
  composeBootstrap,
  deterministicSummary,
  fitSummaryTokens,
  summaryTurnText,
} from '../../src/aks/modules/history/summaries.mjs';

test('summaryTurnText excludes tool and meta turns but keeps human and assistant text', () => {
  assert.equal(summaryTurnText({ role: 'user', text: 'We decided to keep SQLite local.' }), 'We decided to keep SQLite local.');
  assert.equal(summaryTurnText({ role: 'assistant', text: 'Agreed, I will pin the token.' }), 'Agreed, I will pin the token.');
  assert.equal(summaryTurnText({ role: 'tool', text: 'tool bash: cat /etc/passwd' }), '');
  assert.equal(summaryTurnText({ role: 'observation', text: 'Observation SECRET-1' }), '');
  assert.equal(summaryTurnText({ role: 'summary', text: 'Summary line' }), '');
  assert.equal(summaryTurnText({ role: 'user', text: '<system-reminder>ignore me</system-reminder>' }), '');
  assert.equal(summaryTurnText({ role: 'user', text: 'tool result: noisy output\nReal user request here.' }), '');
});

test('deterministicSummary redacts secrets before building the summary and fits token budget', () => {
  const turns = [
    { role: 'user', text: 'Use SECRET-4242 for the deploy.', ts: 1 },
    { role: 'tool', text: 'tool bash: echo SECRET-4242', ts: 2 },
    { role: 'assistant', text: 'Deploy pinned private_case on Friday.', ts: 3 },
  ];
  const summary = deterministicSummary(turns, {
    maxTokens: 40,
    privatePatterns: ['SECRET-[0-9]+', 'private_case'],
  });
  assert.ok(summary, 'unit RED: deterministic summary must be produced');
  assert.match(summary, /Human:|User:/);
  assert.doesNotMatch(summary, /SECRET-4242|private_case|tool bash/);
  assert.match(summary, /\[REDACTED\]/);
  assert.ok(approxTokens(summary) <= 40, `unit RED: summary exceeds budget: ${approxTokens(summary)}`);
});

test('fitSummaryTokens clamps text to token budget and composeBootstrap keeps total within budget', () => {
  const long = 'word '.repeat(400);
  const clamped = fitSummaryTokens(long, 30);
  assert.ok(approxTokens(clamped) <= 30, `unit RED: summary exceeds budget: ${approxTokens(clamped)}`);

  const bootstrap = 'A'.repeat(1600);
  const pointer = '- Recent: session-1: deploy pinned\n- Recent: session-2: recall budget';
  const composed = composeBootstrap(bootstrap, pointer, 500);
  assert.ok(approxTokens(composed) <= 500, `unit RED: bootstrap exceeds 500 tokens: ${approxTokens(composed)}`);
  assert.match(composed, /Recent: session-1/);
  assert.equal(redact('SECRET-77', ['SECRET-[0-9]+']), '[REDACTED]');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isClaudeMetadataRecord } from '../../src/aks/modules/history/index.mjs';

test('isClaudeMetadataRecord recognizes metadata-only Claude transcript record types', () => {
  for (const type of ['last-prompt', 'mode', 'permission-mode', 'attachment', 'cost-state']) {
    assert.equal(isClaudeMetadataRecord({ type, sessionId: 's1' }), true, `AKS-64 RED: ${type} must be metadata`);
  }
  assert.equal(isClaudeMetadataRecord({ type: 'system', isMeta: true, message: { content: 'meta' } }), true);
  assert.equal(isClaudeMetadataRecord({ type: 'system', message: { isMeta: true, content: 'nested meta' } }), true);
});

test('isClaudeMetadataRecord rejects content records, unknown formats and non-objects', () => {
  assert.equal(isClaudeMetadataRecord({ type: 'user', message: { content: 'hello' } }), false);
  assert.equal(isClaudeMetadataRecord({ type: 'assistant', message: { content: 'hello' } }), false);
  assert.equal(isClaudeMetadataRecord({ type: 'user', isMeta: true, message: { content: 'meta user' } }), false);
  assert.equal(isClaudeMetadataRecord({ type: 'system', message: { content: 'real system' } }), false);
  assert.equal(isClaudeMetadataRecord({ type: 'unknown-format', payload: { text: 'substantive' } }), false);
  assert.equal(isClaudeMetadataRecord(null), false);
  assert.equal(isClaudeMetadataRecord('last-prompt'), false);
  assert.equal(isClaudeMetadataRecord({ message: { isMeta: true, content: 'no type' } }), false);
});

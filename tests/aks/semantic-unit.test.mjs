import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cosine, parseEmbedding, semanticConfig } from '../../src/aks/semantic.mjs';

test('semantic helpers: config normalization, embedding parsing and cosine', () => {
  assert.deepEqual(semanticConfig({ semantic: false }), {
    enabled: false, provider: 'command', cmd: '', model: '', dimensions: 0, minScore: 0.25,
  });
  const config = semanticConfig({ semantic: { enabled: true, model: 'm', dimensions: 3 } });
  assert.equal(config.enabled, true);
  assert.equal(config.model, 'm');
  assert.equal(config.provider, 'command');
  assert.deepEqual(parseEmbedding('[1, 0, 0]'), [1, 0, 0]);
  assert.deepEqual(parseEmbedding('{"embedding":[0,1]}'), [0, 1]);
  assert.throws(() => parseEmbedding('{"bad":true}'), /embedding/i);
  assert.ok(Math.abs(cosine([1, 0], [1, 0]) - 1) < 1e-9);
  assert.ok(Math.abs(cosine([1, 0], [0, 1])) < 1e-9);
  assert.throws(() => cosine([1], [1, 2]), /dimension/i);
});

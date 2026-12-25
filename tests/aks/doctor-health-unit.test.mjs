import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudePluginArchiveCheck } from '../../src/aks/modules/agent-adapters/claude-plugin.mjs';

const RUNTIME_FILES = [
  'plugin/claude-code/runtime/bin/aks',
  'plugin/claude-code/runtime/src/aks/cli.mjs',
  'plugin/claude-code/runtime/vendor/yaml/dist/index.js',
  'plugin/claude-code/runtime/vendor/yaml/package.json',
];

function writeRuntime(root, files = RUNTIME_FILES) {
  for (const rel of files) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '// fixture\n');
  }
}

test('claudePluginArchiveCheck reports ok for complete runtime outside a git checkout', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-archive-outside-'));
  try {
    writeRuntime(root);
    const result = claudePluginArchiveCheck({ root });
    assert.equal(result.name, 'claude-archive');
    assert.equal(result.status, 'ok', `AKS-55 RED: complete external runtime must be ok: ${JSON.stringify(result)}`);
    assert.match(result.detail, /not a git checkout|runtime files present/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('claudePluginArchiveCheck warns for incomplete runtime outside a git checkout', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-archive-outside-bad-'));
  try {
    writeRuntime(root, RUNTIME_FILES.filter((rel) => !rel.endsWith('vendor/yaml/dist/index.js')));
    const result = claudePluginArchiveCheck({ root });
    assert.equal(result.name, 'claude-archive');
    assert.equal(result.status, 'warn', `AKS-55 RED: incomplete external runtime must warn: ${JSON.stringify(result)}`);
    assert.match(result.detail, /vendor\/yaml\/dist\/index\.js/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

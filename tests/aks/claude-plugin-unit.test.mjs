import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { invocationFor, resolveAksBin } from '../../plugin/claude-code/scripts/aks-launcher.mjs';

test('resolveAksBin prefers AKS_BIN and returns null when no candidate exists', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-launcher-unit-'));
  try {
    const bin = path.join(root, 'custom-aks');
    fs.writeFileSync(bin, '#!/usr/bin/env node\n');
    const resolved = resolveAksBin({
      env: { AKS_BIN: bin, HOME: path.join(root, 'home'), PATH: '' },
      scriptDirectory: path.join(root, 'missing', 'scripts'),
    });
    assert.equal(resolved, path.resolve(bin));

    const missing = resolveAksBin({
      env: { HOME: path.join(root, 'home'), PATH: path.join(root, 'empty-bin') },
      scriptDirectory: path.join(root, 'missing', 'scripts'),
    });
    assert.equal(missing, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('invocationFor wraps node scripts and runs executables directly', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-launcher-unit-'));
  try {
    const nodeScript = path.join(root, 'aks');
    fs.writeFileSync(nodeScript, '#!/usr/bin/env node\n');
    const wrapped = invocationFor(nodeScript, ['mcp'], { execPath: '/usr/bin/node' });
    assert.deepEqual(wrapped, { command: '/usr/bin/node', args: [nodeScript, 'mcp'] });

    const native = path.join(root, 'aks-native');
    fs.writeFileSync(native, '#!/bin/sh\necho ok\n');
    const direct = invocationFor(native, ['version'], { execPath: '/usr/bin/node' });
    assert.deepEqual(direct, { command: native, args: ['version'] });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

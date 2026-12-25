import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const requiredDist = 'plugin/claude-code/runtime/vendor/yaml/dist/index.js';

test('git archive of plugin ships yaml dist and extracted runtime runs version', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-plugin-archive-'));
  try {
    const archiveFile = path.join(root, 'plugin.tar');
    const extractDir = path.join(root, 'extract');
    fs.mkdirSync(extractDir);

    const archived = spawnSync('git', ['archive', '--format=tar', '-o', archiveFile, 'HEAD', 'plugin/claude-code'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    assert.equal(archived.status, 0, `git archive failed: ${archived.stderr}`);

    const listing = spawnSync('tar', ['-tf', archiveFile], { encoding: 'utf8' });
    assert.equal(listing.status, 0, `tar list failed: ${listing.stderr}`);
    const entries = listing.stdout.split('\n').filter(Boolean);
    assert.ok(entries.includes(requiredDist), `git archive HEAD plugin/claude-code must include ${requiredDist}`);
    assert.ok(entries.includes('plugin/claude-code/runtime/vendor/yaml/package.json'), 'archive must include yaml package metadata');

    const unpacked = spawnSync('tar', ['-xf', archiveFile, '-C', extractDir], { encoding: 'utf8' });
    assert.equal(unpacked.status, 0, `tar extract failed: ${unpacked.stderr}`);

    const runtimeBin = path.join(extractDir, 'plugin/claude-code/runtime/bin/aks');
    const home = path.join(root, 'home');
    const aksHome = path.join(root, 'aks');
    fs.mkdirSync(home, { recursive: true });
    const version = spawnSync(process.execPath, [runtimeBin, 'version'], {
      cwd: root,
      env: { ...process.env, HOME: home, AKS_HOME: aksHome },
      encoding: 'utf8',
    });
    assert.equal(version.status, 0, `extracted runtime version failed: ${version.stderr}`);
    assert.doesNotMatch(version.stderr, /ERR_MODULE_NOT_FOUND/);
    assert.equal(JSON.parse(version.stdout).version, pkg.version);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

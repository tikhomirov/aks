import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectProject, isTempRootPath } from '../../src/aks/project.mjs';

function sandbox() {
  // The mkdtemp root plays the role of a foreign temp root (a stand-in for /tmp)
  // left by another tool, holding stray project docs.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-temp-root-'));
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '# stray project docs\n');
  fs.mkdirSync(path.join(root, '.ai'), { recursive: true });
  fs.writeFileSync(path.join(root, '.ai', 'INDEX.md'), '# stray\n');
  // A nested directory inside that temp root — where a user actually works.
  const nested = path.join(root, 'sandbox', 'deep');
  fs.mkdirSync(nested, { recursive: true });
  return { root, nested, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('isTempRootPath recognizes default and injected temp roots', () => {
  const s = sandbox();
  try {
    assert.equal(isTempRootPath(os.tmpdir()), true, 'real os.tmpdir() is a temp root');
    assert.equal(isTempRootPath(s.root, { tempRoots: [s.root] }), true, 'injected temp root is a temp root');
    assert.equal(isTempRootPath(s.nested, { tempRoots: [s.root] }), false, 'nested dir is not the temp root');
  } finally {
    s.cleanup();
  }
});

test('detectProject does not treat a temp root as a project root', () => {
  const s = sandbox();
  try {
    // Injected temp root (no write to the real /tmp needed): the nested directory
    // must not resolve to the temp root holding stray docs.
    const explicit = detectProject(s.nested, { tempRoots: [s.root] });
    assert.equal(explicit, null, 'temp root must not be returned as the project root');
  } finally {
    s.cleanup();
  }
});

test('detectProject still finds a real project in a normal directory tree', () => {
  const s = sandbox();
  try {
    const real = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-real-project-'));
    fs.writeFileSync(path.join(real, 'package.json'), JSON.stringify({ name: 'demo' }));
    const deep = path.join(real, 'a', 'b');
    fs.mkdirSync(deep, { recursive: true });
    try {
      const detected = detectProject(deep);
      assert.equal(detected.path, real, 'a real project under os.tmpdir() is still detected');
      assert.equal(detected.name, path.basename(real));
    } finally {
      fs.rmSync(real, { recursive: true, force: true });
    }
  } finally {
    s.cleanup();
  }
});

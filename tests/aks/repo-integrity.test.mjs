import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(fileURLToPath(import.meta.url), '..', '..', '..');

function trackedFiles(pattern) {
  return execFileSync('git', ['ls-files', pattern], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
}

function skillsAksDirs() {
  return fs
    .readdirSync(path.join(repoRoot, 'skills', 'aks'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(repoRoot, 'skills', 'aks', entry.name, 'SKILL.md')))
    .map((entry) => `skills/aks/${entry.name}/SKILL.md`);
}

test('CI workflow is tracked in git', () => {
  const files = trackedFiles('.github/workflows/*.yml');
  assert.ok(
    files.includes('.github/workflows/ci.yml'),
    `.github/workflows/ci.yml must be tracked, got: ${JSON.stringify(files)}`,
  );
});

test('all skills/aks SKILL.md files are tracked in git', () => {
  assert.ok(fs.existsSync(path.join(repoRoot, 'skills', 'aks')), 'skills/aks/ must exist on disk');
  const tracked = new Set(trackedFiles('skills/aks/**'));
  const onDisk = skillsAksDirs();
  assert.ok(onDisk.length > 0, 'skills/aks/ must contain system skills on disk');
  const missing = onDisk.filter((f) => !tracked.has(f));
  assert.deepEqual(missing, [], 'untracked skills/aks SKILL.md files');
});

test('skills/aks are shipped in the npm package', async () => {
  const pkg = JSON.parse(await fs.promises.readFile(path.join(repoRoot, 'package.json'), 'utf8'));
  const files = pkg.files ?? [];
  assert.ok(
    files.includes('skills/aks') || files.includes('skills'),
    'package.json "files" must include skills/aks so the npm package ships AKS system skills',
  );
});

test('default skills manifest points the system source at skills/aks', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'skills', 'sources.json'), 'utf8'));
  const system = (manifest.sources ?? []).filter((source) => source.origin === 'system');
  assert.ok(system.length > 0, 'manifest must define a system source');
  for (const source of system) {
    assert.equal(
      String(source.path ?? '').replaceAll('\\', '/'),
      'skills/aks',
      'system source must point at skills/aks only',
    );
  }
});

test('runtime keeps system and installed skills in separate directories', async () => {
  const { paths, ensureDirs } = await import('../../src/aks/paths.mjs');
  const home = path.join(repoRoot, 'tmp', 'repo-integrity-home');
  fs.rmSync(home, { recursive: true, force: true });
  const p = paths({ home });
  ensureDirs(p);
  const systemRoot = path.resolve(p.systemSkillsDir);
  const activeRoot = path.resolve(p.activeSkillsDir);
  assert.notEqual(systemRoot, activeRoot, 'system and active skill roots must differ');
  assert.ok(systemRoot.includes(path.join('skills', 'system')), `system root must end with skills/system: ${systemRoot}`);
  assert.ok(activeRoot.includes(path.join('skills', 'active')), `active root must end with skills/active: ${activeRoot}`);
  const { syncSkills } = await import('../../src/aks/modules/skills/sources.mjs');
  const report = syncSkills(null, p, { offline: true });
  const systemSkill = report.installed.find((item) => item.origin === 'system');
  assert.ok(systemSkill, `sync must install system skills, got: ${JSON.stringify({ installed: report.installed, errors: report.errors })}`);
  const systemDir = path.join(p.systemSkillsDir, systemSkill.name, 'SKILL.md');
  const activeDir = path.join(p.activeSkillsDir, systemSkill.name, 'SKILL.md');
  assert.ok(fs.existsSync(systemDir), `system skill must be installed into system dir: ${systemDir}`);
  assert.ok(!fs.existsSync(activeDir), 'system skill must not leak into the active dir');
});

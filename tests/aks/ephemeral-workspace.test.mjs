import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { detectProject, isTransientWorkspacePath } from '../../src/aks/project.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-ephemeral-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  const workspace = path.join(home, '.bb/plugins/environment-personal-workspace/host-data/workspaces/thr_abc123');
  for (const dir of [home, project, workspace]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'demo' }));
  fs.writeFileSync(path.join(workspace, 'AGENTS.md'), '# thr_abc123\n');
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  const run = (args, { cwd = project } = {}) => spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = () => json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  const p = () => paths({ home: aksHome });
  return { root, home, project, workspace, run, json, init, p, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('BB thread workspaces are not detected or auto-registered as AKS projects', () => {
  const s = sandbox();
  try {
    assert.equal(isTransientWorkspacePath(s.workspace), true);
    assert.equal(isTransientWorkspacePath(s.project), false);
    assert.equal(detectProject(s.workspace), null);
    assert.ok(detectProject(s.project));

    s.init();
    const remember = s.run(['remember', 'do not create a thr_ project', '--key', 'noise.check'], { cwd: s.workspace });
    assert.notEqual(remember.status, 0, 'remember must not succeed without a registered project');
    assert.match(remember.stderr, /No registered project detected/);

    const initProject = s.run(['project', 'init', '--code', 'VPN', '--skills', 'none'], { cwd: s.workspace });
    assert.notEqual(initProject.status, 0, 'project init must refuse a transient workspace');
    assert.match(initProject.stderr, /Refusing to register transient BB thread workspace/);

    const db = openMemory({ p: s.p() });
    try {
      const rows = db.prepare('SELECT id, name, path FROM projects').all();
      assert.deepEqual(rows, []);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

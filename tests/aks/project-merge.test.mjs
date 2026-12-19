import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { mergeProjects, projectById, rebindIntegrationProject, unarchiveProject } from '../../src/aks/project.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-merge-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const dirA = path.join(root, 'project-a');
  const dirB = path.join(root, 'project-b');
  for (const dir of [home, dirA, dirB]) fs.mkdirSync(dir, { recursive: true });
  for (const dir of [dirA, dirB]) fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: path.basename(dir) }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  const run = (args, { cwd = dirA } = {}) => spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = () => json(['init', '--yes', '--no-import', '--no-skills', '--no-timers'], { cwd: dirA });
  const register = (code, dir) => json(['project', 'init', '--code', code, '--skills', 'none'], { cwd: dir });
  const p = () => paths({ home: aksHome });
  return { root, home, aksHome, dirA, dirB, env, run, json, init, register, p, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('project merge moves project-scoped data and keeps numbering monotonic', () => {
  const s = sandbox();
  try {
    s.init();
    const a = s.register('MRG', s.dirA);
    const b = s.register('TGT', s.dirB);
    s.run(['task', 'start', 'a one', '--tag', 'docs'], { cwd: s.dirA });
    s.run(['task', 'start', 'a two', '--tag', 'docs'], { cwd: s.dirA });
    s.json(['project', 'numbering', 'set', '--start', '2', '--project', 'TGT'], { cwd: s.dirB });
    const aId = a.project?.id ?? a.id;
    const bId = b.project?.id ?? b.id;
    s.json(['decision', 'create', '--key', 'merge-dec', '--title', 'Merge decision', '--options', 'A|B'], { cwd: s.dirA });
    s.json(['strategy', 'create', '--title', 'Merge strategy', '--vision', 'v', '--value', 'v', '--differentiation', 'd', '--goals', 'g1|g2'], { cwd: s.dirA });
    s.json(['project', 'skills', 'draft', '--name', 'merge-skill', '--description', 'Use when merging projects.', '--body', '1. Do the first step.\n2. Check the result.'], { cwd: s.dirA });

    const dry = s.json(['project', 'merge', '--from', 'MRG', '--to', 'TGT', '--dry-run'], { cwd: s.dirA });
    assert.equal(dry.sequence.next_number, 3);
    const dbBefore = openMemory({ p: s.p() });
    try {
      assert.equal(dbBefore.prepare('SELECT next_number FROM project_sequences WHERE project_id = ?').get(aId).next_number, 3);
      assert.equal(dbBefore.prepare('SELECT next_number FROM project_sequences WHERE project_id = ?').get(bId).next_number, 2);
    } finally {
      dbBefore.close();
    }

    const merged = s.json(['project', 'merge', '--from', 'MRG', '--to', 'TGT', '--apply'], { cwd: s.dirA });
    assert.equal(merged.applied, true);
    assert.equal(merged.sequence.next_number, 3);

    const db = openMemory({ p: s.p() });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM project_sequences WHERE project_id = ?').get(aId).n, 0, 'source sequence was not removed');
      assert.equal(db.prepare('SELECT next_number FROM project_sequences WHERE project_id = ?').get(bId).next_number, 3);
      for (const table of ['strategies', 'decisions', 'project_skills']) {
        assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ?`).get(aId).n, 0, `${table} left on source`);
        assert.ok(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ?`).get(bId).n > 0, `${table} not moved to target`);
      }
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('project unarchive makes a merged source usable again', () => {
  const s = sandbox();
  try {
    s.init();
    const a = s.register('MRG', s.dirA);
    s.register('TGT', s.dirB);
    s.run(['task', 'start', 'a one', '--tag', 'docs'], { cwd: s.dirA });
    s.json(['project', 'merge', '--from', 'MRG', '--to', 'TGT', '--apply'], { cwd: s.dirA });
    const unarchived = s.json(['project', 'unarchive', 'MRG'], { cwd: s.dirA });
    assert.equal(unarchived.archived, false);
    const next = s.run(['task', 'start', 'after unarchive', '--tag', 'docs'], { cwd: s.dirA });
    assert.equal(next.status, 0, next.stderr);
    assert.match(next.stdout, new RegExp(`${a.code}-\\d+`));
  } finally {
    s.cleanup();
  }
});

test('project rebind moves project skills and merges sequences', () => {
  const s = sandbox();
  try {
    s.init();
    const a = s.register('RBA', s.dirA);
    const b = s.register('RBB', s.dirB);
    s.json(['project', 'skills', 'draft', '--name', 'rebind-skill', '--description', 'Use when rebinding.', '--body', '1. Do the first step.\n2. Check the result.'], { cwd: s.dirA });
    const aId = a.project?.id ?? a.id;
    const bId = b.project?.id ?? b.id;
    const db = openMemory({ p: s.p() });
    try {
      db.prepare("INSERT OR REPLACE INTO project_sequences(project_id, next_number, last_issued, updated_at) VALUES(?,?,?,?)").run(aId, 5, 4, Date.now());
      db.prepare("INSERT OR REPLACE INTO project_sequences(project_id, next_number, last_issued, updated_at) VALUES(?,?,?,?)").run(bId, 2, 1, Date.now());
      db.prepare("INSERT INTO integration_projects(server_id, external_project_id, project_id) VALUES('srv','ext',?)").run(aId);
      const result = rebindIntegrationProject(db, {
        serverId: 'srv',
        externalProjectId: 'ext',
        targetProjectId: bId,
        mergeFrom: aId,
        dryRun: false,
      });
      assert.equal(result.applied, true);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM project_skills WHERE project_id = ?').get(aId).n, 0);
      assert.ok(db.prepare('SELECT COUNT(*) AS n FROM project_skills WHERE project_id = ?').get(bId).n > 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM project_sequences WHERE project_id = ?').get(aId).n, 0);
      assert.equal(db.prepare('SELECT next_number FROM project_sequences WHERE project_id = ?').get(bId).next_number, 5);
      assert.ok(projectById(db, bId));
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('merge sequence plan is monotonic and unarchive restores the merged source', () => {
  const s = sandbox();
  try {
    s.init();
    const a = s.register('UNA', s.dirA);
    const b = s.register('UNB', s.dirB);
    const aId = a.project?.id ?? a.id;
    const bId = b.project?.id ?? b.id;
    const db = openMemory({ p: s.p() });
    try {
      db.prepare('INSERT OR REPLACE INTO project_sequences(project_id, next_number, last_issued, updated_at) VALUES(?,?,?,?)').run(aId, 7, 6, Date.now());
      db.prepare('INSERT OR REPLACE INTO project_sequences(project_id, next_number, last_issued, updated_at) VALUES(?,?,?,?)').run(bId, 3, 2, Date.now());

      const dry = mergeProjects(db, { from: aId, to: bId, dryRun: true });
      assert.equal(dry.sequence.next_number, 7);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM project_sequences WHERE project_id = ?').get(aId).n, 1, 'dry run must not move sequences');

      const applied = mergeProjects(db, { from: aId, to: bId, dryRun: false });
      assert.equal(applied.applied, true);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM project_sequences WHERE project_id = ?').get(aId).n, 0, 'source sequence was not removed');
      assert.equal(db.prepare('SELECT next_number FROM project_sequences WHERE project_id = ?').get(bId).next_number, 7);
      assert.ok(db.prepare('SELECT archived_at FROM projects WHERE id = ?').get(aId).archived_at, 'merge should archive the source');

      const unarchived = unarchiveProject(db, aId);
      assert.equal(unarchived.archived, false);
      assert.equal(db.prepare('SELECT archived_at FROM projects WHERE id = ?').get(aId).archived_at, null);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

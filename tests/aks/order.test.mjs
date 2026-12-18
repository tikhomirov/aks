import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory } from '../../src/aks/db.mjs';
import { buildGraph } from '../../src/aks/graph.mjs';
import { maintain } from '../../src/aks/maintain.mjs';
import { remember } from '../../src/aks/memory.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { pruneNoiseProjects } from '../../src/aks/project.mjs';

function insertProject(db, { id, name, path: projectPath, code = null }) {
  db.prepare(`
    INSERT INTO projects(id, path, name, code, domains, created_at, last_seen)
    VALUES(?,?,?,?,'[]',?,?)
  `).run(id, projectPath, name, code, Date.now(), Date.now());
}

test('memory order: graph hides empty projects, noise projects archive, auto-proposed archived separately', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-order-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const db = openMemory({ p: paths({ home }) });
  try {
    insertProject(db, { id: 'p_real', name: 'real', path: '/home/alex/Projects/real', code: 'REA' });
    insertProject(db, { id: 'p_empty', name: 'empty-real', path: '/home/alex/Projects/empty-real' });
    insertProject(db, { id: 'p_tmp', name: 'claude-mem-opencode-abc', path: '/tmp/claude-mem-opencode-abc' });
    insertProject(db, { id: 'legacy_old', name: 'old', path: null });
    remember(db, { project: 'p_real', scope: 'project', key: 'fact.real', text: 'Active fact' });
    remember(db, { project: 'p_real', scope: 'project', key: 'auto.prop', text: 'Auto proposed fact', status: 'proposed', confidence: 0.45, source: 'reflect:turn:1' });
    remember(db, { project: 'p_real', scope: 'project', key: 'manual.prop', text: 'Manual proposed fact', status: 'proposed', confidence: 0.45, source: 'cli' });

    const graph = buildGraph(db);
    assert.ok(graph.nodes.some((node) => node.id === 'project:p_real'));
    assert.ok(!graph.nodes.some((node) => node.id === 'project:p_empty'));
    assert.ok(!graph.nodes.some((node) => node.id === 'project:p_tmp'));
    assert.deepEqual(graph.stats.byProject.map((project) => project.id), ['p_real']);

    const preview = pruneNoiseProjects(db, { cwd: '/home/alex/Projects/real', dryRun: true });
    assert.ok(preview.wouldArchive.some((project) => project.id === 'p_tmp'));
    assert.ok(preview.wouldArchive.some((project) => project.id === 'legacy_old'));
    assert.ok(!preview.wouldArchive.some((project) => project.id === 'p_empty'), 'real empty project is kept');
    assert.ok(!preview.wouldArchive.some((project) => project.id === 'p_real'));
    const applied = pruneNoiseProjects(db, { cwd: '/home/alex/Projects/real', dryRun: false });
    assert.ok(applied.archived.some((project) => project.id === 'p_tmp'));
    assert.equal(db.prepare('SELECT archived_at FROM projects WHERE id = ?').get('p_tmp').archived_at > 0, true);
    assert.equal(db.prepare('SELECT archived_at FROM projects WHERE id = ?').get('p_empty').archived_at, null);

    const dry = maintain(db, db, { dryRun: true, archiveAutoProposed: true });
    assert.equal(dry.proposedArchived, 1);
    const result = maintain(db, db, { dryRun: false, archiveAutoProposed: true });
    assert.equal(result.proposedArchived, 1);
    assert.equal(db.prepare("SELECT status FROM memories WHERE key = 'auto.prop'").get().status, 'archived');
    assert.equal(db.prepare("SELECT status FROM memories WHERE key = 'manual.prop'").get().status, 'proposed');
    assert.equal(db.prepare("SELECT status FROM memories WHERE key = 'fact.real'").get().status, 'active');
  } finally {
    db.close();
  }
});

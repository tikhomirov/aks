import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory } from '../../src/aks/db.mjs';
import { buildGraph } from '../../src/aks/graph.mjs';
import { remember } from '../../src/aks/memory.mjs';
import { paths } from '../../src/aks/paths.mjs';

test('graph hides foreign private memory and applies project/type filters', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-graph-unit-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const db = openMemory({ p: paths({ home }) });
  try {
    const ts = Date.now();
    db.prepare('INSERT INTO projects(id, path, name, code, domains, created_at, last_seen) VALUES(?,?,?,?,?,?,?)')
      .run('p_a', '/tmp/a', 'Alpha', 'ALP', '[]', ts, ts);
    db.prepare('INSERT INTO projects(id, path, name, code, domains, created_at, last_seen) VALUES(?,?,?,?,?,?,?)')
      .run('p_b', '/tmp/b', 'Beta', 'BET', '[]', ts, ts);
    remember(db, { project: 'p_a', scope: 'project', key: 'shared.fact', text: 'Shared alpha fact', type: 'fact' });
    remember(db, { project: 'p_a', scope: 'project', key: 'private.fact', text: 'Private alpha fact', type: 'fact', channel: 'private', agentId: 'agent-a' });
    remember(db, { project: 'p_b', scope: 'project', key: 'beta.fact', text: 'Beta fact', type: 'fact' });
    const all = buildGraph(db, { agentId: 'agent-b' });
    assert.ok(!all.nodes.some((node) => node.label === 'Private alpha fact'));
    const own = buildGraph(db, { agentId: 'agent-a' });
    assert.ok(own.nodes.some((node) => node.label === 'Private alpha fact'));
    const filtered = buildGraph(db, { projectIds: ['ALP'], types: ['fact'] });
    assert.ok(filtered.nodes.some((node) => node.label === 'Shared alpha fact'));
    assert.ok(!filtered.nodes.some((node) => node.label === 'Beta fact'));
    db.prepare('INSERT INTO tasks(id, project_id, number, description, status, created_at, updated_at) VALUES(?,?,?,?,?,?,?)').run('ALP-1','p_a',1,'ISO task','done','2026-12-15T10:00:00Z','2026-12-16T10:00:00Z');
    const normalized = buildGraph(db, { projectIds: ['ALP'] });
    const isoNode = normalized.nodes.find((node) => node.id === 'task:ALP-1');
    assert.equal(typeof isoNode.updated_at, 'number');
    const limited = buildGraph(db, { limit: 50 });
    assert.equal(limited.meta.limit, 50);
  } finally {
    db.close();
  }
});

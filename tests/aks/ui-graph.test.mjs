import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { queryGraph } from '../../src/aks/ui-graph.mjs';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-ui-graph-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const p = paths({ home });
  const db = openMemory({ p });
  try {
    db.exec(`
      INSERT INTO projects(id, name, code, created_at, last_seen, archived_at) VALUES
        ('p_a','Alpha','AAA',1,1,NULL), ('p_b','Beta','BBB',1,1,NULL), ('p_c','Past','CCC',1,1,2);
      INSERT INTO tasks(id, project_id, number, description, created_at, updated_at) VALUES
        ('AAA-1','p_a',1,'Add a page',1,2), ('BBB-1','p_b',1,'Review',1,2);
      INSERT INTO memories(scope, project_id, type, key, title, body, channel, hash, created_at, updated_at, task_id) VALUES
        ('project','p_a','fact','a','Entry','Body','shared','a',1,2,NULL),
        ('project','p_a','fact','b','Private','Hidden','private','b',1,2,'AAA-1'),
        ('task','p_a','fact','c','Handoff','Body','handoff','c',1,2,'AAA-1'),
        ('global',NULL,'fact','d','Global','Body','shared','d',1,2,NULL),
        ('project','p_c','fact','e','Retired','Body','shared','e',1,2,NULL);
      INSERT INTO memory_links(from_id, to_id, relation, created_at) VALUES
        (1, 2, 'related', 1), (1, 3, 'related', 1), (3, 4, 'related', 1);
    `);
  } finally {
    db.close();
  }
  return (params) => queryGraph(p, new URLSearchParams(params));
}

test('knowledge graph shows only the requested project and edges between visible nodes', (t) => {
  const query = fixture(t);
  const graph = query('project=aaa');
  assert.deepEqual(graph, query('project=p_a'));
  assert.equal(graph.truncated, false);
  assert.deepEqual(graph.nodes.map(row => row.id).sort(), ['m_1', 'm_3', 'project:p_a', 'task:AAA-1']);
  assert.deepEqual(graph.edges.map(({ source, target, relation }) => [source, target, relation]), [
    ['project:p_a', 'm_1', 'contains'],
    ['project:p_a', 'm_3', 'contains'],
    ['project:p_a', 'task:AAA-1', 'contains'],
    ['m_1', 'm_3', 'related'],
    ['task:AAA-1', 'm_3', 'handoff'],
  ]);
  const empty = { nodes: [], edges: [], truncated: false };
  assert.deepEqual(query('project=CCC'), empty);
  assert.deepEqual(query('project=UNKNOWN'), empty);
});

test('all-project graph excludes private and archived data, including metadata and aggregate counts', (t) => {
  const query = fixture(t);
  const graph = query('project=all&channels=private');
  assert.deepEqual(query(''), graph);
  assert.ok(graph.nodes.some(node => node.label === 'Global'));
  assert.ok(graph.nodes.some(node => node.label === 'Beta'));
  assert.doesNotMatch(JSON.stringify(graph), /Private|Hidden|Retired|Past|Body|m_2|m_5|metadata|stats/);
  const ids = new Set(graph.nodes.map(node => node.id));
  assert.ok(graph.edges.every(edge => ids.has(edge.source) && ids.has(edge.target)));
});

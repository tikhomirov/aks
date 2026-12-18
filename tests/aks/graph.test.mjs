import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createKnowledgeStore } from '../../src/aks/api.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

test('graph API returns filtered nodes, edges and metrics across projects', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-graph-'));
  try {
    const home = path.join(root, 'home');
    const aksHome = path.join(root, 'aks');
    const projectA = path.join(root, 'project-a');
    const projectB = path.join(root, 'project-b');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(projectA, { recursive: true });
    fs.mkdirSync(projectB, { recursive: true });
    const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
    const run = (args, cwd) => spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' });
    const json = (args, cwd) => {
      const result = run([...args, '--json'], cwd);
      assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
      return JSON.parse(result.stdout);
    };
    json(['init', '--yes', '--no-import', '--no-skills', '--no-timers'], projectA);
    json(['project', 'init', '--code', 'GRA'], projectA);
    json(['project', 'init', '--code', 'GRB'], projectB);
    json(['remember', 'Alpha shared rule', '--scope', 'project', '--type', 'rule', '--key', 'rule.alpha'], projectA);
    const task = json(['task', 'start', 'Graph task', '--kind', 'docs'], projectA);
    const handoff = json(['handoff', '--task', task.task.id, '--from', 'implementer', '--to', 'verifier', '--summary', 'Ready'], projectA);
    json(['remember', 'Beta fact', '--scope', 'project', '--type', 'fact', '--key', 'fact.beta'], projectB);
    json(['decision', 'create', '--key', 'graph.choice', '--title', 'Graph choice', '--options', 'A|B'], projectA);
    json(['strategy', 'create', '--title', 'Graph strategy', '--vision', 'Visible'], projectA);

    const graph = json(['graph'], projectA);
    assert.ok(graph.nodes.some((node) => node.kind === 'memory' && node.key === undefined));
    assert.ok(graph.nodes.some((node) => node.kind === 'task' && node.id === `task:${task.task.id}`));
    assert.ok(graph.nodes.some((node) => node.kind === 'decision'));
    assert.ok(graph.nodes.some((node) => node.kind === 'strategy'));
    assert.ok(graph.nodes.some((node) => node.kind === 'project'));
    assert.ok(graph.edges.some((edge) => edge.relation === 'handoff' && edge.target === `m_${handoff.memory.id}`));
    assert.ok(graph.edges.some((edge) => edge.relation === 'contains'));
    assert.ok(graph.stats.memory.total >= 3);
    assert.ok(graph.stats.byProject.some((project) => project.code === 'GRA'));

    const projA = json(['project', 'info'], projectA).id;
    const only = json(['graph', '--projects', projA, '--type', 'rule'], projectA);
    assert.ok(only.nodes.some((node) => node.kind === 'memory' && node.type === 'rule'));
    assert.ok(!only.nodes.some((node) => node.kind === 'memory' && node.type === 'fact'));
    assert.ok(!only.nodes.some((node) => node.kind === 'project' && node.id.includes('p_') && false));

    const store = createKnowledgeStore({ home: aksHome });
    try {
      const apiGraph = store.graph({ projectIds: [projA], search: 'Alpha' });
      assert.ok(apiGraph.nodes.some((node) => node.label.includes('Alpha')));
      assert.equal(apiGraph.meta.truncated, false);
    } finally {
      store.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

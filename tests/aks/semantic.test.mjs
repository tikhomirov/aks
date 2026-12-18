import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createKnowledgeStore } from '../../src/aks/api.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

test('optional semantic search uses configured local embedder and stays off by default', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-semantic-'));
  try {
    const home = path.join(root, 'home');
    const aksHome = path.join(root, 'aks');
    const project = path.join(root, 'project');
    const embedder = path.join(root, 'embed.mjs');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(embedder, `
      import fs from 'node:fs';
      const text = fs.readFileSync(0, 'utf8').toLowerCase();
      const vector = /sql|sqlite|database/.test(text) ? [1, 0] : /browser|render/.test(text) ? [0, 1] : [0.5, 0.5];
      process.stdout.write(JSON.stringify(vector));
    `);
    const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
    const run = (args) => spawnSync(process.execPath, [bin, ...args], { cwd: project, env, encoding: 'utf8' });
    const json = (args) => {
      const result = run([...args, '--json']);
      assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
      return JSON.parse(result.stdout);
    };

    json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    json(['project', 'init', '--code', 'DEM']);
    json(['remember', 'SQL database engine', '--scope', 'project', '--key', 'db.engine']);
    json(['remember', 'Browser rendering engine', '--scope', 'project', '--key', 'ui.engine']);
    assert.equal(json(['recall', 'sqlite']).items.length, 0, 'semantic is off by default');

    const configFile = path.join(aksHome, 'config', 'config.json');
    const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    config.semantic = {
      enabled: true,
      provider: 'command',
      cmd: `${process.execPath} ${embedder}`,
      model: 'test-local-2d',
      dimensions: 2,
      minScore: 0.5,
    };
    fs.writeFileSync(configFile, JSON.stringify(config, null, 2));

    const status = json(['semantic', 'status']);
    assert.equal(status.enabled, true);
    assert.equal(status.model, 'test-local-2d');
    const indexed = json(['semantic', 'reindex']);
    assert.equal(indexed.indexed, 2);
    assert.equal(indexed.errors.length, 0);

    const hit = json(['recall', 'sqlite']);
    assert.equal(hit.items[0].key, 'db.engine');
    assert.ok(hit.items[0]._semantic > 0.9);

    const metrics = json(['memory', 'metrics']);
    assert.equal(metrics.active, 2);
    assert.equal(metrics.embeddings, 2);
    assert.equal(metrics.byScope.project, 2);

    const store = createKnowledgeStore({ home: aksHome });
    try {
      assert.equal(store.semanticStatus().enabled, true);
      assert.equal(store.semanticStatus().embeddings, 2);
      assert.equal(store.memoryMetrics().active, 2);
      const updated = store.semanticUpdate({ enabled: false });
      assert.equal(updated.enabled, false);
      assert.equal(store.semanticStatus().enabled, false);
    } finally {
      store.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

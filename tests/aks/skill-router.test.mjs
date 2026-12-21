import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function skillFile(name, description, body = '1. Inspect the repository.\n2. Apply the procedure carefully.\n3. Verify the result and report evidence.') {
  return `---\nname: ${name}\ndescription: "${description}"\n---\n\n# ${name}\n\n${body}\n`;
}

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-skill-router-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const source = path.join(root, 'source');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'router-demo' }));
  const writeSkill = (relative, name, description, frontmatter = '') => {
    const dir = path.join(source, relative);
    fs.mkdirSync(dir, { recursive: true });
    const raw = skillFile(name, description).replace('---\n\n#', `${frontmatter}---\n\n#`);
    fs.writeFileSync(path.join(dir, 'SKILL.md'), raw);
  };
  writeSkill('skills/seo/seo-demo', 'seo-demo', 'Use when auditing SEO indexing and traffic.');
  writeSkill('skills/code/laravel-demo', 'laravel-demo', 'Use when building Laravel apps.', 'category: laravel\n');
  const manifest = path.join(root, 'manifest.json');
  fs.writeFileSync(manifest, JSON.stringify({
    version: 1,
    sources: [{ name: 'test-skills', type: 'local', path: source, origin: 'external' }],
  }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  const run = (args, { cwd = project, input = undefined, extraEnv = {} } = {}) => spawnSync(process.execPath, [bin, ...args], {
    cwd,
    env: { ...env, ...extraEnv },
    encoding: 'utf8',
    input,
  });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = () => json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  const bbSkillsDir = path.join(home, '.bb', 'skills');
  return { root, home, aksHome, source, project, manifest, env, run, json, init, bbSkillsDir, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('skills router toggles a generated skill-router, hides the catalog and restores links', () => {
  const s = sandbox();
  try {
    s.init();
    const synced = s.json(['skills', 'sync', '--manifest', s.manifest, '--agent', 'bb']);
    assert.equal(synced.ok, true);
    assert.ok(fs.existsSync(path.join(s.bbSkillsDir, 'seo-demo')));
    assert.ok(fs.existsSync(path.join(s.bbSkillsDir, 'laravel-demo')));

    const on = s.json(['skills', 'router', 'on', '--agent', 'bb']);
    assert.equal(on.enabled, true);
    assert.equal(on.router, 'skill-router');
    const entries = fs.readdirSync(s.bbSkillsDir);
    assert.deepEqual(entries, ['skill-router']);
    const indexLink = path.join(s.bbSkillsDir, 'skill-router');
    assert.ok(fs.lstatSync(indexLink).isSymbolicLink());
    const routerFile = path.join(s.aksHome, 'config', 'skills', 'router', 'skill-router', 'SKILL.md');
    assert.ok(fs.existsSync(routerFile));
    const routerText = fs.readFileSync(routerFile, 'utf8');
    assert.match(routerText, /aks_skills/);
    assert.match(routerText, /seo/);
    assert.match(routerText, /laravel/);

    const categories = s.json(['skills', 'categories']);
    assert.equal(categories.enabled, true);
    assert.equal(categories.categories.length, 20);
    const seo = categories.categories.find((item) => item.id === 'seo');
    const laravel = categories.categories.find((item) => item.id === 'laravel');
    assert.equal(seo.count, 1);
    assert.equal(laravel.count, 1);

    const seoList = s.json(['skills', 'list', '--category', 'seo']);
    assert.deepEqual(seoList.map((item) => item.name), ['seo-demo']);
    assert.equal(seoList[0].category, 'seo');

    const recategorized = s.json(['skills', 'category', 'laravel-demo', 'testing']);
    assert.equal(recategorized.category, 'testing');
    const testingList = s.json(['skills', 'list', '--category', 'testing']);
    assert.deepEqual(testingList.map((item) => item.name), ['laravel-demo']);

    const invalid = s.run(['skills', 'category', 'laravel-demo', 'made-up-category', '--json']);
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr + invalid.stdout, /Unknown category|not in the fixed category registry/i);

    const resync = s.json(['skills', 'sync', '--manifest', s.manifest, '--agent', 'bb']);
    assert.equal(resync.ok, true);
    assert.deepEqual(fs.readdirSync(s.bbSkillsDir), ['skill-router']);

    const off = s.json(['skills', 'router', 'off', '--agent', 'bb']);
    assert.equal(off.enabled, false);
    assert.equal(fs.existsSync(routerFile), false);
    const restored = fs.readdirSync(s.bbSkillsDir).sort();
    assert.deepEqual(restored, ['laravel-demo', 'seo-demo']);
    assert.ok(fs.lstatSync(path.join(s.bbSkillsDir, 'seo-demo')).isSymbolicLink());
  } finally {
    s.cleanup();
  }
});

test('AKS MCP exposes category listing and filtering while AKS_MCP_DISABLE still mutes it', () => {
  const s = sandbox();
  try {
    s.init();
    s.json(['skills', 'sync', '--manifest', s.manifest, '--agent', 'bb']);
    const input = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'skills_categories', arguments: {} } }),
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'skills_list', arguments: { category: 'seo' } } }),
    ].join('\n') + '\n';
    const result = s.run(['mcp'], { input });
    const responses = result.stdout.trim().split('\n').map((line) => JSON.parse(line));
    const list = responses.find((item) => item.id === 2);
    assert.ok(list.result.tools.some((tool) => tool.name === 'skills_categories'));
    const categories = responses.find((item) => item.id === 3);
    assert.match(categories.result.content[0].text, /seo: 1/);
    const filtered = responses.find((item) => item.id === 4);
    assert.match(filtered.result.content[0].text, /seo-demo/);
    assert.doesNotMatch(filtered.result.content[0].text, /laravel-demo/);

    const disabled = s.run(['mcp'], {
      input: [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      ].join('\n') + '\n',
      extraEnv: { AKS_MCP_DISABLE: '1' },
    });
    const disabledList = disabled.stdout.trim().split('\n').map((line) => JSON.parse(line)).find((item) => item.id === 2);
    assert.deepEqual(disabledList.result.tools, []);
  } finally {
    s.cleanup();
  }
});

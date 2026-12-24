import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-recall-budget-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  const run = (args, options = {}) => spawnSync(process.execPath, [bin, ...args], {
    cwd: options.cwd ?? project,
    env: { ...env, ...(options.env ?? {}) },
    encoding: 'utf8',
  });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  return { root, home, aksHome, project, run, json, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function rememberMany(s, count, { keyPrefix, queryToken, bodySize = 260 }) {
  for (let i = 1; i <= count; i += 1) {
    const pad = `${String(i).padStart(2, '0')} ${'x'.repeat(bodySize)}`;
    const body = `${queryToken} запись ${i}. ${pad}`;
    const res = s.json([
      'remember', body,
      '--scope', 'global',
      '--key', `${keyPrefix}.${i}`,
      '--type', 'fact',
    ]);
    assert.equal(res.action, 'created', `expected created for ${i}: ${JSON.stringify(res)}`);
  }
}

test('recall returns total and truncation note when token budget trims results', () => {
  const s = sandbox();
  try {
    rememberMany(s, 12, { keyPrefix: 'budget.trim', queryToken: 'budgettrimtoken', bodySize: 260 });

    const result = s.json(['recall', 'budgettrimtoken', '--scope', 'global', '--limit', '50']);
    assert.equal(result.total, 12);
    assert.equal(Array.isArray(result.items), true);
    assert.ok(result.items.length < result.total, `expected trimmed items, got ${result.items.length} of ${result.total}`);
    assert.ok(result.items.length > 0, 'expected at least one item');

    const text = s.run(['recall', 'budgettrimtoken', '--scope', 'global', '--limit', '50']);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /показано\s+\d+\s+из\s+12/i);
    assert.match(text.stdout, /max-tokens|--max-tokens/);

    const full = s.json(['recall', 'budgettrimtoken', '--scope', 'global', '--limit', '50', '--max-tokens', '99999']);
    assert.equal(full.total, 12);
    assert.equal(full.items.length, 12);
    const fullText = s.run(['recall', 'budgettrimtoken', '--scope', 'global', '--limit', '50', '--max-tokens', '99999']);
    assert.equal(fullText.status, 0, fullText.stderr);
    assert.doesNotMatch(fullText.stdout, /показано\s+\d+\s+из\s+\d+/i);
  } finally {
    s.cleanup();
  }
});

test('recall --brief fits more cards than full text at same token budget', () => {
  const s = sandbox();
  try {
    rememberMany(s, 12, { keyPrefix: 'budget.brief', queryToken: 'budgetbrieftoken', bodySize: 260 });

    const brief = s.json(['recall', 'budgetbrieftoken', '--scope', 'global', '--limit', '50', '--max-tokens', '200', '--brief']);
    const full = s.json(['recall', 'budgetbrieftoken', '--scope', 'global', '--limit', '50', '--max-tokens', '200']);

    assert.equal(brief.total, 12);
    assert.equal(full.total, 12);
    assert.ok(brief.items.length > 0, 'brief should return at least one item');
    assert.ok(full.items.length > 0, 'full should return at least one item');
    assert.ok(brief.items.length > full.items.length,
      `expected brief (${brief.items.length}) to fit more cards than full (${full.items.length}) at same budget`);
  } finally {
    s.cleanup();
  }
});

test('recall --max-tokens 0 means unlimited budget and CLI accepts it', () => {
  const s = sandbox();
  try {
    rememberMany(s, 12, { keyPrefix: 'budget.zero', queryToken: 'budgetzerotoken', bodySize: 260 });

    const result = s.run(['recall', 'budgetzerotoken', '--scope', 'global', '--limit', '50', '--max-tokens', '0', '--json']);
    assert.equal(result.status, 0, `expected --max-tokens 0 to be accepted: ${result.stderr}\n${result.stdout}`);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.total, 12);
    assert.equal(parsed.items.length, parsed.total);
    assert.equal(parsed.items.length, 12);
  } finally {
    s.cleanup();
  }
});

test('recall text mode omits truncation note when nothing was trimmed', () => {
  const s = sandbox();
  try {
    rememberMany(s, 3, { keyPrefix: 'budget.full', queryToken: 'budgetfulltoken', bodySize: 80 });

    const result = s.json(['recall', 'budgetfulltoken', '--scope', 'global', '--limit', '50', '--max-tokens', '99999']);
    assert.equal(result.total, 3);
    assert.equal(result.items.length, 3);

    const text = s.run(['recall', 'budgetfulltoken', '--scope', 'global', '--limit', '50', '--max-tokens', '99999']);
    assert.equal(text.status, 0, text.stderr);
    assert.doesNotMatch(text.stdout, /обрезан|показано\s+\d+\s+из\s+\d+/i);
  } finally {
    s.cleanup();
  }
});

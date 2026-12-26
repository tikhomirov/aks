import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { configuredSummaries } from '../../src/aks/db.mjs';
import {
  recentWorkPointer,
  summarizeSession,
  summarizeSessions,
} from '../../src/aks/modules/history/summaries.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { approxTokens } from '../../src/aks/util.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-session-summaries-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'summaries-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  delete env.OPENCODE_DB;
  const run = (args, { cwd = project, input } = {}) =>
    spawnSync(process.execPath, [bin, ...args], { cwd, env, input, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed:\nstdout=${result.stdout}\nstderr=${result.stderr}`);
    return JSON.parse(result.stdout);
  };
  const configFile = path.join(aksHome, 'config', 'config.json');
  const configure = (patch) => {
    const current = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : {};
    fs.writeFileSync(configFile, `${JSON.stringify({ ...current, ...patch }, null, 2)}\n`);
  };
  const init = () => json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  const openHistoryDb = (options = { readOnly: false }) => new DatabaseSync(path.join(aksHome, 'data', 'history.db'), options);
  const openMemoryDb = (options = { readOnly: false }) => new DatabaseSync(path.join(aksHome, 'data', 'aks.db'), options);
  return { root, home, aksHome, project, run, json, init, configure, configFile, openHistoryDb, openMemoryDb, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function seedSession(historyDb, { id = 's1', title = 'Demo session', turns = [], now = Date.now() } = {}) {
  historyDb.prepare('INSERT INTO sessions(id, agent, title, started_at, created_at) VALUES(?,?,?,?,?)')
    .run(id, 'claude-code', title, now, now);
  let ts = now;
  for (const turn of turns) {
    ts += 1;
    historyDb.prepare('INSERT INTO turns(session_id, agent, role, text, ts, hash) VALUES(?,?,?,?,?,?)')
      .run(id, 'claude-code', turn.role, turn.text, ts, `${id}-turn-${ts}-${turn.role}`);
  }
}

test('AKS-58 RED: without explicit summaries config nothing changes in sessions, bootstrap or reflect', () => {
  const s = sandbox();
  try {
    s.init();
    let historyDb = s.openHistoryDb();
    try {
      seedSession(historyDb, {
        id: 's-disabled',
        turns: [
          { role: 'user', text: 'Remember: we always prefer SQLite local storage.' },
          { role: 'assistant', text: 'Agreed, no network required.' },
        ],
      });
    } finally {
      historyDb.close();
    }

    const p = paths({ home: s.aksHome });
    assert.equal(configuredSummaries(p).enabled, false);
    historyDb = s.openHistoryDb();
    try {
      const result = summarizeSessions(historyDb, { config: configuredSummaries(p) });
      assert.equal(result.enabled, false);
      assert.equal(result.updated, 0);
      assert.equal(historyDb.prepare('SELECT summary FROM sessions WHERE id = ?').get('s-disabled').summary, null);
      const pointer = recentWorkPointer(historyDb, { config: configuredSummaries(p) });
      assert.equal(pointer.text, '');
    } finally {
      historyDb.close();
    }

    const hook = s.run(['hook', 'claude', 'session-start'], { input: JSON.stringify({ session_id: 's-disabled', cwd: s.project }) });
    assert.equal(hook.status, 0, hook.stderr);
    const context = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext;
    assert.doesNotMatch(context, /Recent work|s-disabled/);
    assert.ok(approxTokens(context) <= 500);

    const reflected = s.json(['reflect', '--dry-run']);
    assert.ok(reflected.candidates.length > 0);
    assert.ok(reflected.candidates.some((c) => c.source === 'reflect:turn:1'));
    assert.equal(reflected.candidates.some((c) => String(c.source).startsWith('reflect:summary:')), false);
  } finally {
    s.cleanup();
  }
});

test('AKS-58 RED: empty session produces no summary; deterministic summaries redact privatePatterns, exclude tool/meta and fit budget', () => {
  const s = sandbox();
  try {
    s.init();
    s.configure({
      privatePatterns: ['SECRET-[0-9]+', 'private_case'],
      summaries: { enabled: true, maxTokens: 60 },
    });
    const p = paths({ home: s.aksHome });
    const config = configuredSummaries(p);
    assert.equal(config.enabled, true);
    assert.equal(config.maxTokens, 60);

    const historyDb = s.openHistoryDb();
    try {
      seedSession(historyDb, { id: 's-empty', turns: [] });
      seedSession(historyDb, {
        id: 's-tool-only',
        turns: [{ role: 'tool', text: 'tool bash: cat SECRET-1' }, { role: 'user', text: '<system-reminder>service</system-reminder>' }],
      });
      const empty = summarizeSession(historyDb, 's-empty', { config, privatePatterns: ['SECRET-[0-9]+'] });
      assert.equal(empty.changed, false);
      assert.equal(empty.summary, null);
      assert.equal(historyDb.prepare('SELECT summary FROM sessions WHERE id = ?').get('s-empty').summary, null);

      const toolOnly = summarizeSession(historyDb, 's-tool-only', { config, privatePatterns: ['SECRET-[0-9]+'] });
      assert.equal(toolOnly.changed, false, 'tool/meta only session must not be summarized');
      assert.equal(toolOnly.summary, null);

      seedSession(historyDb, {
        id: 's-main',
        turns: [
          { role: 'user', text: 'Remember: deploy with SECRET-4242 and private_case.' },
          { role: 'tool', text: 'tool bash: echo SECRET-4242' },
          { role: 'assistant', text: 'We always prefer pinned local models for summaries.' },
        ],
      });
      const main = summarizeSession(historyDb, 's-main', { config, privatePatterns: ['SECRET-[0-9]+', 'private_case'] });
      assert.equal(main.changed, true);
      assert.equal(main.source, 'deterministic');
      assert.ok(main.summary);
      assert.ok(approxTokens(main.summary) <= config.maxTokens, `summary exceeds budget: ${approxTokens(main.summary)}`);
      assert.doesNotMatch(main.summary, /SECRET-4242|private_case|tool bash/);
      assert.match(main.summary, /\[REDACTED\]/);
      assert.match(main.summary, /prefer/i);

      const stored = historyDb.prepare('SELECT summary FROM sessions WHERE id = ?').get('s-main').summary;
      assert.equal(stored, main.summary);
      const repeat = summarizeSession(historyDb, 's-main', { config, privatePatterns: ['SECRET-[0-9]+', 'private_case'] });
      assert.equal(repeat.changed, false, 'repeated summarization must be idempotent');
    } finally {
      historyDb.close();
    }
  } finally {
    s.cleanup();
  }
});

test('AKS-58 RED: configured LLM command receives redacted input and its output becomes a budgeted summary', () => {
  const s = sandbox();
  try {
    s.init();
    const cmd = `${process.execPath} -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>process.stdout.write('LLM: '+d.trim().slice(0,80)))"`;
    s.configure({
      privatePatterns: ['SECRET-[0-9]+'],
      summaries: { enabled: true, maxTokens: 80, cmd },
    });
    const p = paths({ home: s.aksHome });
    const config = configuredSummaries(p);
    const historyDb = s.openHistoryDb();
    try {
      seedSession(historyDb, {
        id: 's-llm',
        turns: [{ role: 'user', text: 'Use SECRET-999 for the release.' }],
      });
      const result = summarizeSession(historyDb, 's-llm', { config, privatePatterns: ['SECRET-[0-9]+'], force: true });
      assert.equal(result.source, 'llm');
      assert.equal(result.changed, true);
      assert.match(result.summary, /^LLM:/);
      assert.doesNotMatch(result.summary, /SECRET-999/);
      assert.ok(approxTokens(result.summary) <= config.maxTokens);
    } finally {
      historyDb.close();
    }
  } finally {
    s.cleanup();
  }
});

test('AKS-58 RED: bootstrap pointer of recent work fits SessionStart token budget without duplicating full summaries', () => {
  const s = sandbox();
  try {
    s.init();
    s.configure({ summaries: { enabled: true, maxTokens: 90 } });
    const p = paths({ home: s.aksHome });
    const config = configuredSummaries(p);
    const historyDb = s.openHistoryDb();
    try {
      for (let i = 1; i <= 12; i += 1) {
        seedSession(historyDb, {
          id: `s-${i}`,
          title: `Session ${i}`,
          now: Date.now() + i,
          turns: [{ role: 'user', text: `Task ${i} summary focus ${'x'.repeat(i * 3)}.` }],
        });
      }
      const summaryResult = summarizeSessions(historyDb, { config, limit: 12 });
      assert.equal(summaryResult.updated, 12);
      const pointer = recentWorkPointer(historyDb, { config, maxTokens: 160 });
      assert.ok(pointer.items.length > 0);
      assert.ok(approxTokens(pointer.text) <= 160, `pointer exceeds budget: ${approxTokens(pointer.text)}`);
      for (const item of pointer.items) {
        assert.ok(!pointer.text.includes(historyDb.prepare('SELECT summary FROM sessions WHERE id = ?').get(item.id).summary),
          'pointer must not duplicate full summary text');
      }
    } finally {
      historyDb.close();
    }

    const hook = s.run(['hook', 'claude', 'session-start'], { input: JSON.stringify({ session_id: 'new', cwd: s.project }) });
    assert.equal(hook.status, 0, hook.stderr);
    const context = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext;
    assert.match(context, /Recent work|s-12/);
    assert.ok(approxTokens(context) <= 500, `SessionStart context exceeds 500 tokens: ${approxTokens(context)}`);
  } finally {
    s.cleanup();
  }
});

test('AKS-58 RED: reflect takes candidates from summaries with source mark, excludes tool/meta and does not duplicate on repeat', () => {
  const s = sandbox();
  try {
    s.init();
    s.configure({
      privatePatterns: ['SECRET-[0-9]+'],
      summaries: { enabled: true, maxTokens: 120 },
    });
    const p = paths({ home: s.aksHome });
    const historyDb = s.openHistoryDb();
    try {
      seedSession(historyDb, {
        id: 's-reflect',
        turns: [
          { role: 'user', text: 'Remember: we always prefer SQLite SECRET-555 locally.' },
          { role: 'tool', text: 'tool bash: we always prefer SECRET-555 from tool output.' },
        ],
      });
      summarizeSessions(historyDb, { config: configuredSummaries(p), privatePatterns: ['SECRET-[0-9]+'] });
    } finally {
      historyDb.close();
    }

    const dry = s.json(['reflect', '--dry-run']);
    assert.ok(dry.candidates.length > 0, 'reflect must produce summary candidates');
    assert.ok(dry.candidates.some((c) => c.source === 'reflect:summary:s-reflect'), `missing summary source: ${JSON.stringify(dry.candidates)}`);
    assert.ok(dry.candidates.every((c) => !String(c.source).startsWith('reflect:turn:')));
    assert.doesNotMatch(JSON.stringify(dry.candidates), /SECRET-555/);

    const applied = s.json(['reflect']);
    assert.ok(applied.created > 0);
    const again = s.json(['reflect']);
    assert.equal(again.created, 0, 'repeated reflect must not create duplicates');

    const memoryDb = s.openMemoryDb({ readOnly: true });
    try {
      const rows = memoryDb.prepare('SELECT body, source FROM memories').all();
      assert.ok(rows.some((row) => String(row.source).startsWith('reflect:summary:')));
      assert.equal(rows.some((row) => String(row.body).includes('SECRET-555')), false);
      assert.equal(rows.some((row) => String(row.body).includes('tool bash')), false);
    } finally {
      memoryDb.close();
    }
  } finally {
    s.cleanup();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { backupDatabases } from '../../src/aks/backup.mjs';
import { openMemory } from '../../src/aks/db.mjs';
import { doctor } from '../../src/aks/doctor.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { redact } from '../../src/aks/util.mjs';
import { safeGitRef } from '../../src/aks/sources.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-audit-fix-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'audit-fix-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  const run = (args, { cwd = project, env: extra = {} } = {}) => spawnSync(process.execPath, [bin, ...args], { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = () => json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  return { root, home, aksHome, project, env, run, json, init, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function memoryCount(aksHome) {
  const db = new DatabaseSync(path.join(aksHome, 'data/aks.db'), { readOnly: true });
  try {
    return db.prepare('SELECT COUNT(*) AS count FROM memories').get().count;
  } finally {
    db.close();
  }
}

test('redact masks JSON-style and common secret formats', () => {
  const cases = [
    ['{"password":"hunter2"}', 'hunter2'],
    ['{"refresh_token": "abc123"}', 'abc123'],
    ['Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature', 'eyJhbGciOiJIUzI1NiJ9.payload.signature'],
    ['jwt eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0In0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', 'eyJzdWIiOiIxMjM0In0'],
    ['stripe sk_live_1234567890abcdef', 'sk_live_1234567890abcdef'],
    ['slack xoxb-123456789012-abcdefghijkl', 'xoxb-123456789012-abcdefghijkl'],
    ['google AIzaSyA1234567890abcdefghijklmnopqrstu', 'AIzaSyA1234567890abcdefghijklmnopqrstu'],
    ['postgres://user:supersecret@host/db', 'supersecret'],
    ['npm_abcdefghijklmnopqrstuvwxyz1234567890', 'npm_abcdefghijklmnopqrstuvwxyz1234567890'],
    ['gitlab glpat-abcdefghijklmnopqrst', 'glpat-abcdefghijklmnopqrst'],
    ['aws_secret_access_key = ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890abcd', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890abcd'],
  ];
  for (const [input, secret] of cases) {
    const output = redact(input);
    assert.ok(!output.includes(secret), `secret not redacted in ${JSON.stringify(input)} → ${JSON.stringify(output)}`);
    assert.match(output, /REDACTED/);
  }
});

test('doctor works when HOME is unset', () => {
  const s = sandbox();
  try {
    s.init();
    const saved = process.env.HOME;
    delete process.env.HOME;
    try {
      const result = doctor(paths({ home: s.aksHome }));
      assert.ok(Array.isArray(result.checks) && result.checks.length > 0);
    } finally {
      if (saved !== undefined) process.env.HOME = saved;
    }
  } finally {
    s.cleanup();
  }
});

test('mcp survives a null line and still answers ping', () => {
  const s = sandbox();
  try {
    s.init();
    const result = spawnSync(process.execPath, [bin, 'mcp'], {
      cwd: s.project,
      env: s.env,
      encoding: 'utf8',
      input: 'null\n{"jsonrpc":"2.0","id":1,"method":"ping"}\n',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /"id":1/);
    assert.doesNotMatch(result.stderr, /Cannot destructure/);
  } finally {
    s.cleanup();
  }
});

test('project init --skills none does not crash', () => {
  const s = sandbox();
  try {
    const result = s.run(['project', 'init', '--code', 'NEW', '--skills', 'none', '--dry-run']);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /Cannot read properties/);
  } finally {
    s.cleanup();
  }
});

test('backup rejects an invalid keep and never deletes all backups', () => {
  const s = sandbox();
  try {
    s.init();
    const first = s.run(['backup']);
    assert.equal(first.status, 0, first.stderr);
    const dir = path.join(s.aksHome, 'data/backups');
    const before = fs.readdirSync(dir).length;
    assert.ok(before >= 2);
    const bad = s.run(['backup', '--keep', 'abc']);
    assert.notEqual(bad.status, 0, 'invalid --keep must fail');
    assert.equal(fs.readdirSync(dir).length, before, 'invalid --keep must not delete backups');
  } finally {
    s.cleanup();
  }
});

test('uninstall --purge keeps unrelated files in AKS_HOME', () => {
  const s = sandbox();
  try {
    s.init();
    const canary = path.join(s.aksHome, 'UNRELATED.txt');
    fs.writeFileSync(canary, 'keep me');
    const result = s.run(['uninstall', '--purge', '--yes']);
    assert.ok(fs.existsSync(canary), `unrelated file was deleted (exit ${result.status}): ${result.stdout}${result.stderr}`);
  } finally {
    s.cleanup();
  }
});

test('boolean flags before a positional argument are not eaten (import markdown --dry-run)', () => {
  const s = sandbox();
  try {
    s.init();
    const before = memoryCount(s.aksHome);
    const note = path.join(s.project, 'Memory', 'note.md');
    fs.mkdirSync(path.dirname(note), { recursive: true });
    fs.writeFileSync(note, '# Note\n\nA durable note for the dry-run test.\n');
    const result = s.run(['import', 'markdown', '--dry-run', note]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(memoryCount(s.aksHome), before, 'dry-run imported a note');
  } finally {
    s.cleanup();
  }
});

test('skills sync rejects a traversal source name and keeps the cache intact', () => {
  const s = sandbox();
  try {
    s.init();
    const cache = path.join(s.aksHome, 'cache');
    fs.mkdirSync(cache, { recursive: true });
    const canary = path.join(cache, 'canary.txt');
    fs.writeFileSync(canary, 'keep');
    const manifest = path.join(s.root, 'sources.json');
    fs.writeFileSync(manifest, `${JSON.stringify({ version: 1, sources: [{ name: '..', type: 'git', url: 'https://127.0.0.1:1/nope.git' }] }, null, 2)}\n`);
    s.run(['skills', 'sync', '--manifest', manifest]);
    assert.ok(fs.existsSync(canary), 'cache outside the sources directory was deleted');
  } finally {
    s.cleanup();
  }
});

test('safeGitRef rejects option-like and malformed refs', () => {
  for (const bad of ['--upload-pack=touch /tmp/pwned', '-branch', 'a..b', 'main branch', 'ref;rm -rf /']) {
    assert.throws(() => safeGitRef(bad), /Unsafe git ref/, `must reject ${JSON.stringify(bad)}`);
  }
  assert.equal(safeGitRef('main'), 'main');
  assert.equal(safeGitRef('v1.2.3'), 'v1.2.3');
  assert.equal(safeGitRef('deadbeef'), 'deadbeef');
  assert.equal(safeGitRef(null), null);
});

test('uninstall --purge refuses an AKS_HOME that is an ancestor of cwd', () => {
  const s = sandbox();
  try {
    const root = path.join(s.root, 'anc');
    const sub = path.join(root, 'subdir');
    fs.mkdirSync(sub, { recursive: true });
    const canary = path.join(root, 'data', 'user-notes.txt');
    fs.mkdirSync(path.dirname(canary), { recursive: true });
    fs.writeFileSync(canary, 'keep');
    s.run(['init', '--yes', '--no-import', '--no-skills', '--no-timers'], { cwd: sub, env: { AKS_HOME: root } });
    const result = s.run(['uninstall', '--purge', '--yes'], { cwd: sub, env: { AKS_HOME: root } });
    assert.ok(fs.existsSync(canary), `ancestor purge deleted unrelated data (exit ${result.status}): ${result.stdout}${result.stderr}`);
  } finally {
    s.cleanup();
  }
});

test('backup fails instead of overwriting the target with a WAL-incomplete copy', () => {
  const s = sandbox();
  try {
    s.init();
    s.run(['remember', 'first row', '--scope', 'global']);
    s.run(['remember', 'second row', '--scope', 'global']);
    const p = paths({ home: s.aksHome });
    const reader = openMemory({ p });
    try {
      reader.exec('BEGIN');
      reader.prepare('SELECT COUNT(*) AS count FROM memories').get();
      s.run(['remember', 'wal row one', '--scope', 'global']);
      s.run(['remember', 'wal row two', '--scope', 'global']);
      const now = Date.now();
      const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
      fs.mkdirSync(p.backupDir, { recursive: true });
      const target = path.join(p.backupDir, `aks-${stamp}.db`);
      fs.writeFileSync(target, 'occupied');
      assert.throws(() => backupDatabases(p, { now }), /backup|VACUUM|integrity|checkpoint|already exists/i);
      assert.equal(fs.readFileSync(target, 'utf8'), 'occupied');
      assert.deepEqual(fs.readdirSync(p.backupDir).filter((name) => name.endsWith('.tmp')), [], 'temporary backup file left behind');
    } finally {
      reader.exec('ROLLBACK');
      reader.close();
    }
  } finally {
    s.cleanup();
  }
});

test('backup includes committed WAL rows', () => {
  const s = sandbox();
  try {
    s.init();
    s.run(['remember', 'first row', '--scope', 'global']);
    s.run(['remember', 'second row', '--scope', 'global']);
    const p = paths({ home: s.aksHome });
    const reader = openMemory({ p });
    try {
      reader.exec('BEGIN');
      reader.prepare('SELECT COUNT(*) AS count FROM memories').get();
      s.run(['remember', 'wal row one', '--scope', 'global']);
      s.run(['remember', 'wal row two', '--scope', 'global']);
      const result = backupDatabases(p, { now: Date.now() });
      const saved = result.report.find((row) => row.action === 'created' && path.basename(row.file).startsWith('aks-'));
      assert.ok(saved, JSON.stringify(result.report));
      const backupDb = new DatabaseSync(saved.file, { readOnly: true });
      try {
        assert.equal(backupDb.prepare('SELECT COUNT(*) AS count FROM memories').get().count, 4);
      } finally {
        backupDb.close();
      }
    } finally {
      reader.exec('ROLLBACK');
      reader.close();
    }
  } finally {
    s.cleanup();
  }
});

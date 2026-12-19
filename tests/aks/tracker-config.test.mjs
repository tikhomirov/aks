import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-tracker-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'tracker-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  const run = (args, { cwd = project, env: extra = {} } = {}) => spawnSync(process.execPath, [bin, ...args], { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = () => {
    json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    json(['project', 'init', '--code', 'TRK', '--skills', 'none']);
  };
  const openDb = () => new DatabaseSync(path.join(aksHome, 'data/aks.db'));
  return { root, home, aksHome, project, env, run, json, init, openDb, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function addJira(s, { secretEnv = 'JIRA_PAT', env = {} } = {}) {
  return s.run([
    'tracker', 'add',
    '--provider', 'jira',
    '--name', 'jira-main',
    '--url', 'https://jira.example.com',
    '--auth', 'pat',
    '--secret-env', secretEnv,
  ], { env });
}

test('tracker add stores a secret reference only', async () => {
  const s = sandbox();
  const token = 'super-secret-token-value-123456';
  try {
    s.init();
    const added = addJira(s, { env: { JIRA_PAT: token } });
    assert.equal(added.status, 0, added.stderr);
    assert.ok(!added.stdout.includes(token), 'add output must not contain the token');

    const db = s.openDb();
    try {
      const row = db.prepare('SELECT * FROM tracker_accounts WHERE id = ?').get('jira-main');
      assert.ok(row, 'account row must exist');
      assert.equal(row.secret_ref, 'JIRA_PAT');
      assert.equal(row.provider, 'jira');
      assert.equal(row.auth_kind, 'pat');
      assert.equal(row.base_url, 'https://jira.example.com');
      assert.ok(!JSON.stringify(row).includes(token), 'database row must not contain the token');
    } finally {
      db.close();
    }

    const list = s.json(['tracker', 'list']);
    assert.ok(!JSON.stringify(list).includes(token), 'list output must not contain the token');
    assert.equal(list.length, 1);
    assert.equal(list[0].secret_ref, 'JIRA_PAT');

    const status = s.json(['tracker', 'status']);
    assert.ok(!JSON.stringify(status).includes(token), 'status output must not contain the token');

    const configFile = path.join(s.aksHome, 'config', 'config.json');
    const stored = fs.readFileSync(configFile, 'utf8');
    assert.ok(!stored.includes(token), 'config.json must not contain the token');
  } finally {
    s.cleanup();
  }
});

test('tracker rejects http url for a remote host', async () => {
  const { validateBaseUrl } = await import('../../src/aks/integrations/config.mjs');
  assert.equal(validateBaseUrl('https://jira.example.com/'), 'https://jira.example.com');
  assert.equal(validateBaseUrl('http://localhost:8080'), 'http://localhost:8080');
  assert.equal(validateBaseUrl('http://127.0.0.1:8080/jira'), 'http://127.0.0.1:8080/jira');
  assert.throws(() => validateBaseUrl('http://example.com'), /https/i);
  assert.throws(() => validateBaseUrl('ftp://example.com'), /https/i);
  assert.throws(() => validateBaseUrl('https://user:pass@example.com'), /credentials/i);

  const s = sandbox();
  try {
    s.init();
    const rejected = s.run([
      'tracker', 'add',
      '--provider', 'jira',
      '--name', 'jira-http',
      '--url', 'http://example.com',
      '--auth', 'pat',
      '--secret-env', 'JIRA_PAT',
    ]);
    assert.equal(rejected.status, 1, 'CLI must reject an http remote url');
    assert.match(rejected.stderr, /https/i);
  } finally {
    s.cleanup();
  }
});

test('tracker bind warns when project code equals external key', async () => {
  const s = sandbox();
  try {
    s.init();
    const added = addJira(s);
    assert.equal(added.status, 0, added.stderr);

    const same = s.json(['tracker', 'bind', '--tracker', 'jira-main', '--external', 'TRK', '--project', 'TRK']);
    assert.equal(same.binding.external_project_key, 'TRK');
    assert.equal(same.binding.direction, 'push');
    assert.ok(same.warning, 'binding must include a warning');
    assert.match(same.warning, /TRK/);

    const text = s.run(['tracker', 'bind', '--tracker', 'jira-main', '--external', 'TRK', '--project', 'TRK']);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /warning/i);

    const different = s.json(['tracker', 'bind', '--tracker', 'jira-main', '--external', 'OPS', '--project', 'TRK', '--direction', 'both']);
    assert.equal(different.binding.external_project_key, 'OPS');
    assert.equal(different.binding.direction, 'both');
    assert.equal(different.warning, null);

    const status = s.json(['tracker', 'status', '--project', 'TRK']);
    assert.equal(status.bindings.length, 2);
    assert.ok(!JSON.stringify(status).includes('JIRA_PAT_VALUE'));
  } finally {
    s.cleanup();
  }
});

test('tracker test connection uses an injected fetch', async () => {
  const { verifyTrackerAccount } = await import('../../src/aks/integrations/registry.mjs');
  const token = 'pat-token-value-abcdef';
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ name: 'agent', displayName: 'AKS Agent' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const account = {
    id: 'jira-main',
    provider: 'jira',
    base_url: 'https://jira.example.com',
    auth_kind: 'pat',
    secret_ref: 'JIRA_PAT',
    config: '{}',
  };

  const result = await verifyTrackerAccount(account, { fetchImpl, secret: token });
  assert.equal(result.ok, true);
  assert.equal(result.account, 'jira-main');
  assert.equal(result.user.name, 'agent');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://jira.example.com/rest/api/2/myself');
  assert.equal(calls[0].init.headers.authorization, `Bearer ${token}`);

  const denied = async () => new Response(`denied ${token}`, { status: 401, statusText: 'Unauthorized' });
  await assert.rejects(
    verifyTrackerAccount(account, { fetchImpl: denied, secret: token }),
    (error) => {
      assert.equal(error.status, 401);
      assert.ok(!error.message.includes(token), 'error message must be redacted');
      return true;
    },
  );

  const unknown = { ...account, provider: 'mystery' };
  await assert.rejects(verifyTrackerAccount(unknown, { fetchImpl, secret: token }), /Unknown tracker provider/i);
});

test('tracker remove requires --yes', async () => {
  const s = sandbox();
  try {
    s.init();
    addJira(s);
    const refused = s.run(['tracker', 'remove', 'jira-main']);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /--yes/);

    const db = s.openDb();
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM tracker_accounts').get().count, 1);
    } finally {
      db.close();
    }

    const removed = s.json(['tracker', 'remove', 'jira-main', '--yes']);
    assert.equal(removed.removed, true);
    const db2 = s.openDb();
    try {
      assert.equal(db2.prepare('SELECT COUNT(*) AS count FROM tracker_accounts').get().count, 0);
    } finally {
      db2.close();
    }
  } finally {
    s.cleanup();
  }
});

test('integrations.yml validation reports invalid values', async () => {
  const { validateIntegrationsConfig } = await import('../../src/aks/integrations/config.mjs');
  const valid = [
    'version: 1',
    'trackers:',
    '  - id: jira-main',
    '    provider: jira',
    '    account: company-jira',
    '    project: PROJ',
    '    direction: both',
    '    issue_type: Task',
    '    labels: [aks]',
  ].join('\n');
  const ok = validateIntegrationsConfig(valid);
  assert.equal(ok.ok, true, ok.errors.join('; '));
  assert.equal(ok.config.trackers[0].id, 'jira-main');

  const badVersion = validateIntegrationsConfig('version: 2\ntrackers: []\n');
  assert.equal(badVersion.ok, false);
  assert.match(badVersion.errors.join('\n'), /version/i);

  const badProvider = validateIntegrationsConfig(valid.replace('provider: jira', 'provider: mystery'));
  assert.equal(badProvider.ok, false);
  assert.match(badProvider.errors.join('\n'), /provider/i);

  const badDirection = validateIntegrationsConfig(valid.replace('direction: both', 'direction: sideways'));
  assert.equal(badDirection.ok, false);
  assert.match(badDirection.errors.join('\n'), /direction/i);

  const missingProject = validateIntegrationsConfig(valid.replace('    project: PROJ\n', ''));
  assert.equal(missingProject.ok, false);
  assert.match(missingProject.errors.join('\n'), /project/i);

  const missingAccount = validateIntegrationsConfig(valid.replace('    account: company-jira\n', ''));
  assert.equal(missingAccount.ok, false);
  assert.match(missingAccount.errors.join('\n'), /account/i);

  const confluence = validateIntegrationsConfig([
    'version: 1',
    'trackers:',
    '  - id: confluence-docs',
    '    provider: confluence',
    '    account: company-atlassian',
    '    space: DOCS',
    '    direction: push',
  ].join('\n'));
  assert.equal(confluence.ok, true, confluence.errors.join('; '));
});

test('secrets file is 0600 and env overrides it', async () => {
  const { paths } = await import('../../src/aks/paths.mjs');
  const { readSecrets, readSecretsFile, resolveSecret, writeSecrets, secretsPath } = await import('../../src/aks/integrations/config.mjs');
  const s = sandbox();
  try {
    const p = paths({ home: s.aksHome });
    fs.mkdirSync(p.configDir, { recursive: true });
    writeSecrets({ JIRA_PAT: 'from-file', JIRA_EMAIL: 'agent@example.com' }, { p });
    const file = secretsPath(p);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'secrets.env must be 0600');
    assert.deepEqual(readSecretsFile(p), { JIRA_PAT: 'from-file', JIRA_EMAIL: 'agent@example.com' });

    const env = { JIRA_PAT: 'from-env' };
    assert.equal(resolveSecret('JIRA_PAT', { p, env }), 'from-env');
    assert.equal(resolveSecret('JIRA_EMAIL', { p, env }), 'agent@example.com');
    assert.equal(readSecrets({ p, env }).JIRA_PAT, 'from-env');
    assert.throws(() => resolveSecret('MISSING_SECRET', { p, env }), /MISSING_SECRET/);

    writeSecrets({ EXTRA: 'value with spaces' }, { p });
    assert.deepEqual(readSecretsFile(p), {
      EXTRA: 'value with spaces',
      JIRA_EMAIL: 'agent@example.com',
      JIRA_PAT: 'from-file',
    });
  } finally {
    s.cleanup();
  }
});

test('tracker tables are created for an existing database', async () => {
  const { paths } = await import('../../src/aks/paths.mjs');
  const { openMemory } = await import('../../src/aks/db.mjs');
  const s = sandbox();
  const tables = [
    'tracker_accounts',
    'tracker_projects',
    'task_tracker_links',
    'tracker_outbox',
    'tracker_conflicts',
    'doc_links',
    'tracker_events',
  ];
  try {
    s.init();
    const dbPath = path.join(s.aksHome, 'data/aks.db');
    const db = new DatabaseSync(dbPath);
    try {
      for (const table of tables) db.exec(`DROP TABLE IF EXISTS ${table}`);
      db.exec('DROP INDEX IF EXISTS tracker_outbox_ready_idx');
    } finally {
      db.close();
    }
    const reopened = openMemory({ p: paths({ home: s.aksHome }) });
    try {
      const names = new Set(reopened.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
      for (const table of tables) assert.ok(names.has(table), `missing table ${table}`);
      const indexes = reopened.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((row) => row.name);
      assert.ok(indexes.includes('tracker_outbox_ready_idx'));
    } finally {
      reopened.close();
    }
  } finally {
    s.cleanup();
  }
});

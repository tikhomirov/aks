import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createRegistry,
  registry,
  coreOwnership,
  plannedTableOwners,
} from '../../src/aks/registry.mjs';

const aksDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/aks');

function readSource(file) {
  return fs.readFileSync(path.join(aksDir, file), 'utf8');
}

function relativeImports(source) {
  const specifiers = [];
  const patterns = [
    /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) specifiers.push(match[1]);
  }
  return specifiers.filter(specifier => specifier.startsWith('.'));
}

function sqlTables(file) {
  const source = readSource(file);
  return [...source.matchAll(
    /CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)/gi,
  )].map(match => match[1]);
}

test('Core files do not import domain modules', () => {
  const coreFiles = ['paths.mjs', 'util.mjs', 'db.mjs', 'registry.mjs', 'modules.mjs'];
  const allowed = new Set(coreFiles);
  const isStaticManifest = (file) => /^modules\/manifests\/[a-z][a-z0-9-]*\.mjs$/.test(file);
  for (const file of coreFiles) {
    for (const specifier of relativeImports(readSource(file))) {
      const imported = path.relative(aksDir, path.resolve(aksDir, path.dirname(file), specifier));
      const manifestImport = file === 'registry.mjs' && isStaticManifest(imported);
      assert.ok(allowed.has(imported) || manifestImport, `${file} imports non-core module ${imported}`);
    }
  }
});

test('module manifests are static files and match the registry catalog', async () => {
  const manifestDir = path.join(aksDir, 'modules', 'manifests');
  const files = fs.readdirSync(manifestDir).filter((file) => file.endsWith('.mjs')).sort();
  assert.ok(files.length > 0, 'no module manifests found');
  for (const file of files) {
    const source = fs.readFileSync(path.join(manifestDir, file), 'utf8');
    assert.equal(/^\s*import\s/m.test(source), false, `${file} must be static data without imports`);
    assert.equal(/^\s*export\s+(?:\*|\{[^}]*\})\s+from\b/m.test(source), false, `${file} must not re-export modules`);
    assert.match(source, /export default\s*\{/, `${file} must default-export a manifest object`);
    const manifest = (await import(path.join(manifestDir, file))).default;
    assert.equal(manifest.id, file.slice(0, -'.mjs'.length), `${file} id must match file name`);
    assert.equal(manifest.id, registry.get(manifest.id)?.id, `${file} must match a registered module`);
  }
  const ids = registry.order.map((id) => `${id}.mjs`).sort();
  assert.deepEqual(files, ids, 'manifest files must match the registered module catalog');
});

test('every MCP tool has a registry owner', () => {
  const source = readSource('mcp.mjs');
  const start = source.indexOf('const TOOLS = [');
  const end = source.indexOf('\n];', start);
  assert.ok(start >= 0 && end > start, 'TOOLS declaration not found');
  const tools = [...source.slice(start, end).matchAll(/\bname:\s*'([^']+)'/g)].map(match => match[1]);
  assert.equal(new Set(tools).size, tools.length, 'duplicate MCP tool names');
  assert.ok(tools.length > 0, 'no MCP tools found');
  for (const tool of tools) {
    const owner = registry.owner('tools', tool);
    assert.ok(owner && registry.get(owner), `MCP tool ${tool} has no registry owner`);
  }
});

test('host operations are owned by modules or the explicit core list', () => {
  const expected = {
    cycles: ['cycle_budget_set'],
    integrations: ['tracker_cloud_read'],
    models: ['semantic_status', 'semantic_update', 'semantic_reindex'],
    analytics: ['graph', 'dashboard'],
    tasks: [
      'project_status', 'project_bind', 'project_rebind', 'project_reconcile',
      'project_resolve', 'project_adopt', 'numbering_get', 'numbering_set',
    ],
  };
  for (const [moduleId, operations] of Object.entries(expected)) {
    for (const operation of operations) {
      assert.equal(registry.owner('operations', operation), moduleId, `owner of ${operation}`);
    }
  }
  assert.deepEqual([...coreOwnership.operations].sort(), ['module_catalog', 'modules', 'status']);
  for (const operation of coreOwnership.operations) {
    assert.equal(registry.owner('operations', operation), undefined, `core operation ${operation} has a module owner`);
  }
});

test('registry rejects duplicate table, operation and command owners', () => {
  const base = {
    id: 'a', version: '1.0.0', coreApi: 1, name: 'A', description: 'First',
  };
  const other = { ...base, id: 'b', name: 'B', description: 'Second' };
  assert.throws(
    () => createRegistry([{ ...base, tables: ['shared_table'] }, { ...other, tables: ['shared_table'] }]),
    /Duplicate tables: shared_table/,
  );
  assert.throws(
    () => createRegistry([
      { ...base, operations: ['shared_operation'] },
      { ...other, operations: ['shared_operation'] },
    ]),
    /Duplicate operations: shared_operation/,
  );
  assert.throws(
    () => createRegistry([
      { ...base, commands: ['shared_command'] },
      { ...other, commands: ['shared_command'] },
    ]),
    /Duplicate commands: shared_command/,
  );
});

test('every CLI command is owned uniquely by a module or the explicit core list', () => {
  const expected = {
    memory: [
      'board', 'claim', 'conflicts', 'feedback', 'forget', 'get', 'handoff', 'import',
      'memory', 'recall', 'reflect', 'release', 'remember', 'resolve',
    ],
    skills: ['project skills', 'skills'],
    context: ['policy'],
    tasks: ['retro', 'task'],
    quality: ['check', 'test'],
    models: ['semantic'],
    strategy: ['decision', 'drift', 'plan', 'strategy'],
    cycles: ['cycle'],
    analytics: ['graph', 'stats'],
    history: ['capture', 'history', 'ingest', 'session'],
    integrations: ['docs', 'tracker'],
  };
  const declared = new Map();
  for (const id of registry.order) {
    const commands = [...registry.get(id).commands].sort();
    assert.deepEqual(commands, expected[id] ?? [], `commands for ${id}`);
    for (const command of commands) {
      assert.equal(declared.has(command), false, `duplicate CLI command owner: ${command}`);
      declared.set(command, id);
      assert.equal(registry.owner('commands', command), id, `owner of ${command}`);
    }
  }
  assert.deepEqual([...declared.keys()].sort(), Object.values(expected).flat().sort());
  assert.deepEqual([...coreOwnership.commands].sort(), [
    'agent', 'assistants', 'backup', 'doctor', 'eval', 'export', 'help', 'init', 'list', 'maintain',
    'mcp', 'modules', 'project', 'selftest', 'serve', 'timers', 'ui', 'uninstall', 'version',
  ]);
  for (const command of coreOwnership.commands) {
    assert.equal(registry.owner('commands', command), undefined, `core command ${command} has module owner`);
    assert.equal(declared.has(command), false, `command ${command} is both core and module owned`);
  }
  const cli = readSource('cli.mjs');
  const branchCommands = [...cli.matchAll(/if \(command === '([a-z][a-z0-9-]*)'/g)].map(match => match[1]);
  assert.ok(branchCommands.length > 0, 'no CLI command branches found');
  for (const command of new Set(branchCommands)) {
    assert.ok(
      registry.owner('commands', command) || coreOwnership.commands.includes(command),
      `CLI command ${command} has no registry or core owner`,
    );
  }
});

test('all schema tables are covered by module, core or explicit planned owners', () => {
  const schemaTables = new Set([
    ...sqlTables('schema.sql'),
    ...sqlTables('history-schema.sql'),
  ]);
  const moduleTables = new Set(registry.order.flatMap(id => registry.get(id).tables));
  const coreTables = new Set(coreOwnership.tables);
  const plannedTables = new Set(Object.values(plannedTableOwners).flat());

  assert.deepEqual([...coreTables].sort(), ['jobs', 'meta']);
  // DEPENDENCIES.md §3 owners Access/Projects are not in the module catalog yet.
  assert.deepEqual([...plannedTables].sort(), [
    'agent_permissions', 'agents', 'integration_events', 'integration_projects',
    'project_sequences', 'projects',
  ]);

  for (const table of moduleTables) {
    assert.ok(!coreTables.has(table), `table ${table} is both module and core owned`);
    assert.ok(!plannedTables.has(table), `table ${table} is both module and planned owned`);
  }
  for (const table of coreTables) {
    assert.ok(!plannedTables.has(table), `table ${table} is both core and planned owned`);
  }

  const declared = new Set([...moduleTables, ...coreTables, ...plannedTables]);
  const uncovered = [...schemaTables].filter(table => !declared.has(table));
  assert.deepEqual(uncovered, [], `uncovered schema tables: ${uncovered.join(', ')}`);

  const missingFromSchema = [...declared].filter(table => !schemaTables.has(table));
  assert.deepEqual(missingFromSchema, [], `declared tables missing from schema: ${missingFromSchema.join(', ')}`);
});

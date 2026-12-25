// Static manifests only. Registering a module must not start its services.
import memory from './modules/manifests/memory.mjs';
import skills from './modules/manifests/skills.mjs';
import context from './modules/manifests/context.mjs';
import tasks from './modules/manifests/tasks.mjs';
import quality from './modules/manifests/quality.mjs';
import models from './modules/manifests/models.mjs';
import orchestrator from './modules/manifests/orchestrator.mjs';
import strategy from './modules/manifests/strategy.mjs';
import cycles from './modules/manifests/cycles.mjs';
import analytics from './modules/manifests/analytics.mjs';
import history from './modules/manifests/history.mjs';
import integrations from './modules/manifests/integrations.mjs';

const surfaces = ['tools', 'operations', 'commands', 'capabilities', 'tables'];

export function createRegistry(manifests) {
  const modules = new Map();
  const owners = new Map(surfaces.map(surface => [surface, new Map()]));
  for (const manifest of manifests) {
    const { id, version, coreApi, name, description } = manifest;
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(id) || !name || !description ||
        typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid manifest: ' + id);
    if (coreApi !== 1) throw new Error('Incompatible Core API: ' + id);
    if (modules.has(id)) throw new Error('Duplicate module: ' + id);
    const entry = { ...manifest };
    for (const key of ['dependencies', 'optionalDependencies', ...surfaces]) {
      const values = manifest[key] ?? [];
      if (!Array.isArray(values) || values.some(value => typeof value !== 'string' || !value.trim())) {
        throw new Error('Invalid ' + key + ' for ' + id);
      }
      entry[key] = Object.freeze([...values]);
      const index = owners.get(key);
      if (!index) continue;
      for (const value of values) {
        if (index.has(value)) throw new Error('Duplicate ' + key + ': ' + value);
        index.set(value, id);
      }
    }
    modules.set(id, Object.freeze(entry));
  }
  const visiting = new Set();
  const ordered = new Set();
  function visit(id) {
    if (ordered.has(id)) return;
    if (visiting.has(id)) throw new Error('Circular dependency: ' + id);
    if (!modules.has(id)) throw new Error('Missing dependency: ' + id);
    visiting.add(id);
    for (const dependency of modules.get(id).dependencies) visit(dependency);
    visiting.delete(id);
    ordered.add(id);
  }
  for (const id of modules.keys()) visit(id);
  return Object.freeze({
    order: Object.freeze([...ordered]),
    get: id => modules.get(id),
    owner: (surface, key) => owners.get(surface)?.get(key),
  });
}

// Core infrastructure ownership stays outside the optional module catalog/profiles.
export const coreOwnership = Object.freeze({
  tables: Object.freeze(['meta', 'jobs']),
  operations: Object.freeze(['status', 'module_catalog', 'modules']),
  commands: Object.freeze([
    'help', 'version', 'modules', 'mcp', 'ui', 'init', 'project', 'agent', 'doctor',
    'backup', 'timers', 'export', 'eval', 'selftest', 'uninstall', 'maintain', 'serve',
  ]),
});

// Tables from docs/architecture/DEPENDENCIES.md §3 whose owning modules (Access,
// Projects) are not in the current module catalog yet. Keep them explicit so
// schema coverage tests fail when a new table appears without an owner.
export const plannedTableOwners = Object.freeze({
  access: Object.freeze(['agents', 'agent_permissions']),
  projects: Object.freeze(['projects', 'integration_projects', 'integration_events', 'project_sequences']),
});

export const registry = createRegistry([
  memory, skills, context, tasks, quality, models, orchestrator,
  strategy, cycles, analytics, history, integrations,
]);

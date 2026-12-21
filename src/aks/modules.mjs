import { registry } from './registry.mjs';
import { readStoredConfig, updateConfig } from './db.mjs';

const tiers = {
  Minimal: ['memory'],
  Assistant: ['skills', 'context'],
  Developer: ['tasks', 'quality'],
  Team: ['models', 'orchestrator'],
  Autonomous: ['strategy', 'cycles', 'analytics'],
};
const ids = registry.order;

function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected module configuration object');
  return value;
}

export function resolveModules(config = {}, project) {
  const states = new Map(ids.map(id => [id, { enabled: true, source: 'legacy' }]));
  let profile = 'Legacy';
  function apply(section, source) {
    const { profile: preset, overrides = {} } = object(section);
    if (preset !== undefined) {
      const index = Object.keys(tiers).indexOf(preset);
      if (index < 0 && preset !== 'Custom') throw new Error('Unknown module profile: ' + preset);
      const selected = Object.values(tiers).slice(0, index + 1).flat();
      for (const id of ids) states.set(id, { enabled: selected.includes(id), source });
      profile = preset;
    }
    for (const [id, enabled] of Object.entries(object(overrides))) {
      if (!states.has(id) || typeof enabled !== 'boolean') throw new Error('Invalid module override: ' + id);
      states.set(id, { enabled, source });
      profile = 'Custom';
    }
  }
  apply(config, 'global');
  const projects = object(config.projects ?? {});
  if (project && Object.hasOwn(projects, project)) apply(projects[project], 'project');
  for (const id of ids) {
    const state = states.get(id);
    const { dependencies, name, description } = registry.get(id);
    const blockedBy = state.enabled ? dependencies.filter(dep => !states.get(dep).active) : [];
    Object.assign(state, { name, description, dependencies, blockedBy, active: state.enabled && !blockedBy.length });
  }
  const enabled = ids.filter(id => states.get(id).active);
  return { profile, modules: Object.fromEntries(states), tools: enabled.flatMap(id => registry.get(id).tools) };
}

export function moduleStatus(p, project) {
  return resolveModules(readStoredConfig(p).modules, project);
}

export function assertModuleAvailable(p, id, project) {
  const state = moduleStatus(p, project).modules[id];
  if (!state) throw new Error('Unknown module: ' + id);
  if (!state.enabled) throw new Error('Module disabled: ' + id);
  if (!state.active) throw new Error('Module suspended: ' + id);
  return state;
}

export function configureModules(p, args, flags) {
  const [action] = args;
  const global = flags.global === true;
  if (flags.global !== undefined && !global || global && flags.project !== undefined) throw new Error('Choose --global or --project ID');
  const project = global ? undefined : flags.project ?? process.env.AKS_PROJECT_ID;
  if (project !== undefined && (typeof project !== 'string' || !project.trim())) throw new Error('Invalid project');
  if (!action) return moduleStatus(p, project);
  if (!global && !flags.project) throw new Error('Specify --global or --project ID for changes');
  const transform = config => applyChange(config, project, args);
  const next = flags['dry-run'] ? transform(readStoredConfig(p)) : updateConfig(p, transform);
  return resolveModules(next.modules, project);
}

function applyChange(config, project, args) {
  const [action, value] = args;
  const global = project === undefined;
  const modules = object(config.modules ?? {});
  const projects = object(modules.projects ?? {});
  const section = global ? modules : Object.hasOwn(projects, project) ? object(projects[project]) : {};
  if (args.length > 2) throw new Error('Unexpected module arguments');
  if (action === 'profile' && value) {
    section.profile = value;
    delete section.overrides;
  } else if (action === 'reset' && !value) {
    delete section.profile;
    delete section.overrides;
  } else if (ids.includes(value) && ['enable', 'disable', 'reset'].includes(action)) {
    const overrides = object(section.overrides ?? {});
    if (action === 'enable') {
      const current = resolveModules(modules, project);
      const required = new Set([value]);
      for (const id of [...ids].reverse()) {
        if (!required.has(id)) continue;
        for (const dep of registry.get(id).dependencies) {
          required.add(dep);
          if (!current.modules[dep].enabled) overrides[dep] = true;
        }
      }
    }
    if (action === 'reset') delete overrides[value];
    else overrides[value] = action === 'enable';
    section.overrides = overrides;
  } else throw new Error('Expected profile NAME, enable ID, disable ID or reset [ID]');
  if (!global) modules.projects = { ...projects, [project]: section };
  resolveModules(modules, project);
  return { ...config, modules };
}

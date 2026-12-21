import { writeJson } from "./util.mjs";
import fs from 'node:fs';

const tiers = {
  Minimal: ['memory'],
  Assistant: ['skills', 'context'],
  Developer: ['tasks', 'quality'],
  Team: ['models', 'orchestrator'],
  Autonomous: ['strategy', 'cycles', 'analytics'],
};
const dependencies = {
  tasks: ['memory'], quality: ['tasks'], orchestrator: ['models', 'tasks'],
  cycles: ['strategy', 'orchestrator'], strategy: ['tasks'],
};
const ids = [...Object.values(tiers).flat(), 'history', 'integrations'];
const tools = {
  memory: ['memory_recall', 'memory_get', 'memory_remember'],
  skills: ['skills_categories', 'skills_list', 'skills_search', 'skills_get', 'skills_learn'],
  history: ['history_search'], tasks: ['task_board'], strategy: ['strategy', 'plan', 'decision'], cycles: ['cycle'],
};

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
  const visiting = new Set();
  function active(id) {
    if (visiting.has(id)) throw new Error('Circular dependency: ' + id);
    visiting.add(id);
    const state = states.get(id);
    const blockedBy = state.enabled ? (dependencies[id] ?? []).filter(dep => !active(dep)) : [];
    visiting.delete(id);
    state.blockedBy = blockedBy;
    state.active = state.enabled && !blockedBy.length;
    return state.active;
  }
  const enabled = ids.filter(active);
  return { profile, modules: Object.fromEntries(states), tools: enabled.flatMap(id => tools[id] ?? []) };
}

function readConfig(p) {
  let config;
  try {
    config = object(JSON.parse(fs.readFileSync(p.configFile, 'utf8')));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return config ?? {};
}

export function moduleStatus(p, project) {
  return resolveModules(readConfig(p).modules, project);
}

export function configureModules(p, args, flags) {
  const [action, value] = args;
  const global = flags.global === true;
  if (flags.global !== undefined && !global || global && flags.project !== undefined) throw new Error('Choose --global or --project ID');
  const project = global ? undefined : flags.project ?? process.env.AKS_PROJECT_ID;
  if (project !== undefined && (typeof project !== 'string' || !project.trim())) throw new Error('Invalid project');
  if (!action) return moduleStatus(p, project);
  if (!global && !flags.project) throw new Error('Specify --global or --project ID for changes');
  const config = readConfig(p);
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
    if (action === 'reset') delete overrides[value];
    else overrides[value] = action === 'enable';
    section.overrides = overrides;
  } else throw new Error('Expected profile NAME, enable ID, disable ID or reset [ID]');
  if (!global) modules.projects = { ...projects, [project]: section };
  const result = resolveModules(modules, project);
  if (!flags['dry-run']) writeJson(p.configFile, { ...config, modules });
  return result;
}

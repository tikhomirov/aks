import fs from 'node:fs';
import path from 'node:path';
import defaults from './catalog.json' with { type: 'json' };
import { operationsFor } from './operations.mjs';
import { paths } from '../../paths.mjs';

export { defaults };
const roleId = /^[a-z][a-z0-9-]{0,39}$/;
const read = name => fs.readFileSync(new URL('./prompts/' + name + '.md', import.meta.url), 'utf8').trim();
const hierarchy = read('common/strategy');
const base = Object.fromEntries(Object.entries(defaults.roles).map(([id, role]) => {
  const template = read('roles/' + id);
  const section = name => template.match(new RegExp('<!-- prompt:section:' + name + ':start -->([\\s\\S]*?)<!-- prompt:section:' + name + ':end -->'))?.[1].trim();
  const mode = section('mode') ?? template;
  return [id, { ...role, profile: id, operations: operationsFor(id),
    instructions: mode.replace('{{hierarchy}}', hierarchy)
      .replace('{{delegation}}', read('common/delegation')).replace('{{supervision}}', read('common/supervision')),
    handoff: section('spawn') ?? mode,
    standalone: section('standalone') ?? mode }];
}));

// Local configuration may specialize duties but never widen its base profile's authority.
export function resolveAssistants(overrides = {}) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) throw Error('Expected assistant roles object');
  const roles = Object.assign(Object.create(null), base);
  for (const [id, entry] of Object.entries(overrides)) {
    if (!roleId.test(id) || ['off','worker','human','constructor','prototype'].includes(id) || !entry || typeof entry !== 'object') throw Error('Invalid assistant role: ' + id);
    const profile = entry.profile ?? (Object.hasOwn(base, id) ? id : undefined);
    const source = Object.hasOwn(base, profile) && base[profile];
    if (!source || (Object.hasOwn(base, id) && profile !== id)) throw Error('Unknown or incompatible assistant profile for ' + id);
    if (!defaults.castes.includes(entry.caste) || entry.caste !== source.caste) throw Error('Invalid caste for ' + id);
    if (typeof entry.boundaries !== 'string' || !entry.boundaries.trim()) throw Error('Missing boundaries for ' + id);
    roles[id] = { ...source, boundaries: entry.boundaries.trim() };
  }
  return roles;
}

export function assistantCatalog(p = paths()) {
  const file = path.join(p.configDir, 'assistants.json');
  let contents;
  try { contents = fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return resolveAssistants(); throw error; }
  return resolveAssistants(JSON.parse(contents));
}

export function assertAssistantOperation(roles, id, operation) {
  if (id === 'human') return;
  const role = roles[id];
  if (!role || !role.operations.includes(operation)) {
    throw Error('AKS role ' + id + (role?.readOnlyMemory ? ' is read-only;' : '') + ' is not allowed to perform operation ' + operation);
  }
}

export function assistantPrompt(roles, id = defaults.defaultRole, { host = 'standalone', handoff = false } = {}) {
  const role = roles[id];
  if (!role) throw Error('Unknown assistant role: ' + id);
  // Assembly glue, not instructions: the Role/Caste header joins the catalog
  // boundaries, and the strategist text names the host (BB -> host) so the
  // same template serves standalone and BB deliveries. Instruction bodies stay
  // in prompts/ templates.
  const header = 'Role: ' + id + ' | Caste: ' + role.caste + '\n' + role.boundaries;
  if (role.profile === 'strategist') return header + '\n\n' + role.instructions.replace('Режим BB', 'Режим хоста');
  if (host === 'bb' && role.profile === 'orchestrator') return header + '\n\n' + role.instructions;
  const duties = role.profile === 'orchestrator'
    ? role.standalone
    : (handoff ? role.handoff : role.instructions);
  return [header, hierarchy, duties].join('\n\n');
}

// Serializable contract for hosts whose configuration hook is synchronous.
export function assistantDelivery(roles = resolveAssistants()) {
  return Object.fromEntries(Object.entries(roles).map(([id, role]) => {
    // Header glue only (Role/Caste + catalog boundaries); instruction text is
    // assembled from prompts/ templates above.
    const header = 'Role: ' + id + ' | Caste: ' + role.caste + '\n' + role.boundaries;
    const mode = ['strategist', 'orchestrator'].includes(role.profile)
      ? assistantPrompt(roles, id, { host: 'bb' })
      : read('common/worker').replace('{{role}}', id).replace('{{hierarchy}}', hierarchy)
        .replace('{{duties}}', header + '\n\n' + role.instructions);
    return [id, { profile: role.profile, caste: role.caste, boundaries: role.boundaries,
      tools: role.tools, readOnlyCode: role.readOnlyCode, readOnlyMemory: role.readOnlyMemory,
      mode, handoff: header + '\n\n' + role.handoff }];
  }));
}

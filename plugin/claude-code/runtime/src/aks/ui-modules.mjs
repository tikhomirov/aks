import { isDeepStrictEqual } from 'node:util';
import { openMemory } from './db.mjs';
import { configureModules, moduleStatus } from './modules.mjs';
import { projectById } from './modules/projects/index.mjs';
import { applySkillsModuleState } from './modules/skills/lifecycle.mjs';
import { registry } from './registry.mjs';

const profiles = ['Minimal', 'Assistant', 'Developer', 'Team', 'Autonomous', 'Custom'];

function moduleTarget(p, selector) {
  const key = typeof selector === 'string' ? selector.trim() : '';
  if (key === 'all') return { scope: 'global', project: null };
  if (!key) throw new Error('Выберите проект или общие настройки.');
  const db = openMemory({ p, readOnly: true });
  try {
    const project = projectById(db, key);
    if (!project || project.archived_at != null || (project.id !== key && project.code !== key.toUpperCase())) {
      throw new Error('Проект не найден.');
    }
    return { scope: 'project', project: project.id };
  } finally {
    db.close();
  }
}

export function readUiModules(p, params) {
  const target = moduleTarget(p, params.get('project') ?? 'all');
  return { ...target, profiles, ...moduleStatus(p, target.project) };
}

function moduleArgs(action, value) {
  if (action === 'reset' && value === undefined) return ['reset'];
  if (action === 'profile') {
    if (!profiles.includes(value)) throw new Error('Неизвестный профиль.');
  } else {
    if (!['enable', 'disable', 'reset'].includes(action)) throw new Error('Недопустимое действие.');
    if (!registry.get(value)) throw new Error('Неизвестный модуль.');
  }
  return [action, value];
}

export function changeUiModules(p, body) {
  if (Object.keys(body).some(key => !['action', 'value', 'project', 'preview'].includes(key))) {
    throw new Error('Недопустимый параметр настройки модулей.');
  }
  const { action, value, preview = true } = body;
  if (typeof preview !== 'boolean') throw new Error('Параметр preview должен быть логическим.');
  const args = moduleArgs(action, value);
  const target = moduleTarget(p, body.project);
  const before = moduleStatus(p, target.project);
  const after = configureModules(p, args, {
    ...(target.project ? { project: target.project } : { global: true }),
    'dry-run': preview,
  });
  // An explicit Skills action also lets the user retry a failed link update.
  const syncLinks = !target.project && (before.modules.skills.active !== after.modules.skills.active || value === 'skills');
  const warning = syncLinks
    ? `AKS ${after.modules.skills.active ? 'обновит' : 'удалит'} управляемые ссылки на навыки у локальных агентов и во всех проектах BB. Файлы навыков сохранятся.`
    : undefined;
  if (syncLinks && !preview) {
    const home = process.env.AKS_BB_HOME || process.env.AKS_USER_HOME || undefined;
    try {
      applySkillsModuleState(p, { home });
    } catch (error) {
      throw new Error(`Настройки сохранены. Не удалось обновить ссылки на навыки. ${error.message}`);
    }
  }
  const changed = registry.order.filter(id => !isDeepStrictEqual(before.modules[id], after.modules[id]));
  return { ok: true, preview, ...target, before, after, changed, warning };
}

import fs from 'node:fs';
import { configuredPrivatePatterns, openMemory, transaction } from './db.mjs';
import { assertModuleAvailable } from './modules.mjs';
import { remember, TYPES } from './modules/memory/index.mjs';
import { projectById } from './modules/projects/index.mjs';
import {
  addTaskComment, taskAssign, completeTask, getTask, setTaskStatus, startTask, syncTasksFile, TASK_KINDS, unblockTask,
} from './modules/tasks/index.mjs';

function requireProject(db, value) {
  const key = typeof value === 'string' ? value.trim() : '';
  if (!key || key === 'all') throw new Error('Выберите проект.');
  const project = projectById(db, key);
  if (!project || project.archived_at != null || (project.id !== key && project.code !== key.toUpperCase())) {
    throw new Error('Проект не найден.');
  }
  return project;
}

function writeTask(p, projectKey, change) {
  const db = openMemory({ p });
  try {
    const project = requireProject(db, projectKey);
    assertModuleAvailable(p, 'tasks', project.id);
    if (!project.path || !fs.statSync(project.path, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('Каталог проекта недоступен.');
    }
    const result = transaction(db, () => {
      const { id, warning } = change(db, project);
      const task = getTask(db, project, id);
      return { task: { ...task, project_code: project.code, project_name: project.name }, warning };
    });
    try {
      syncTasksFile(db, project);
    } catch (error) {
      // The write is committed. A failed mirror refresh must not prompt a second creation.
      result.warning = [result.warning, `Не удалось обновить .ai/TASKS.md. ${error.message}`].filter(Boolean).join('\n');
    }
    return result;
  } finally {
    db.close();
  }
}

function start(db, options) {
  // startTask records a blocked task before throwing on unmet gates. Under the
  // surrounding write transaction only this call can append new task events.
  const { lastId } = db.prepare('SELECT COALESCE(MAX(id), 0) AS lastId FROM task_events').get();
  try {
    return startTask(db, options);
  } catch (error) {
    const event = db.prepare("SELECT task_id FROM task_events WHERE id > ? AND action = 'blocked'").get(lastId);
    if (!event) throw error;
    return { id: event.task_id, warning: error.message };
  }
}

export function createUiTask(p, { project, description, kind = 'code' }) {
  if (typeof description !== 'string' || !description.trim()) throw new Error('Укажите описание задачи.');
  if (!TASK_KINDS.includes(kind)) throw new Error('Неизвестный тип задачи.');
  return writeTask(p, project, (db, target) => start(db, { project: target, description, kind, tags: [kind] }));
}

export function updateUiTask(p, id, { project, status, note, expectedRevision }) {
  if (!['in_progress', 'blocked', 'cancelled', 'done'].includes(status)) throw new Error('Недопустимый статус задачи.');
  if (note != null && typeof note !== 'string') throw new Error('Комментарий должен быть текстом.');
  return writeTask(p, project, (db, target) => {
    const options = { project: target, taskId: id.toUpperCase(), note: note?.trim(), expectedRevision };
    if (status === 'done') return completeTask(db, options);
    if (status === 'in_progress') {
      const current = getTask(db, target, id);
      if (current.status === 'blocked') return unblockTask(db, options);
      if (current.status === 'planned') return start(db, options);
      throw new Error('Начать можно только запланированную или заблокированную задачу.');
    }
    return setTaskStatus(db, { ...options, status });
  });
}

export function createUiMemory(p, { scope = 'project', project, type = 'fact', title, text, status = 'active' }) {
  if (!['project', 'global'].includes(scope)) throw new Error('Выберите область памяти.');
  if (!TYPES.includes(type)) throw new Error('Неизвестный тип записи.');
  if (!['active', 'proposed'].includes(status)) throw new Error('Недопустимый статус записи.');
  if (typeof text !== 'string' || !text.trim()) throw new Error('Укажите текст записи.');
  if (title != null && typeof title !== 'string') throw new Error('Заголовок должен быть текстом.');
  const db = openMemory({ p });
  try {
    const target = scope === 'project' ? requireProject(db, project) : null;
    assertModuleAvailable(p, 'memory', target?.id);
    return remember(db, {
      scope, project: target?.id, type, title: title?.trim(), text, status,
      actor: 'ui', source: 'ui', privatePatterns: configuredPrivatePatterns(p),
    });
  } finally {
    db.close();
  }
}

export function editUiTask(p, id, op, body) {
  return writeTask(p, body.project, (db, project) => {
    const taskId = id.toUpperCase();
    if (op === 'comments') {
      if (typeof body.text !== 'string') throw new Error('Укажите текст комментария.');
      addTaskComment(db, { project, taskId, body: body.text, author: 'AKS UI' });
    } else if (op === 'assign') {
      if (typeof body.assignee !== 'string') throw new Error('Укажите исполнителя.');
      taskAssign(db, { project, taskId, assignee: body.assignee, expectedRevision: body.expectedRevision });
    } else {
      throw new Error('Неизвестная операция.');
    }
    return { id: taskId };
  });
}

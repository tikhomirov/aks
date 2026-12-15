import fs from 'node:fs';
import path from 'node:path';
import { transaction } from './db.mjs';
import { currentProject, projectById } from './project.mjs';
import { now, writeFileAtomic } from './util.mjs';

export const TASK_STATUSES = {
  in_progress: 'в работе',
  blocked: 'заблокирована',
  done: 'выполнена',
  not_done: 'не выполнена',
  cancelled: 'отменена',
};

export const TASK_TRANSITIONS = {
  in_progress: ['blocked', 'done', 'not_done', 'cancelled'],
  blocked: ['in_progress', 'done', 'not_done', 'cancelled'],
  done: [],
  not_done: [],
  cancelled: [],
};

export const DESCRIPTION_LIMIT = 100;
export const DEFAULT_PASS_SCORE = 5;

export function isFinalStatus(status) {
  return ['done', 'not_done', 'cancelled'].includes(status);
}

export function normalizeDescription(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function validateDescription(value) {
  const description = normalizeDescription(value);
  if (!description) throw new Error('Нужно описание задачи: aks task start "краткое описание"');
  if (description.length > DESCRIPTION_LIMIT) {
    throw new Error(`Описание задачи длиннее ${DESCRIPTION_LIMIT} символов (${description.length}). Сократи до одной строки.`);
  }
  return description;
}

export function taskProject(db, { cwd = process.cwd(), project = null } = {}) {
  const found = project ? projectById(db, project) : currentProject(db, { cwd, create: false });
  if (!found) throw new Error('Проект не зарегистрирован. Сначала: aks project init --code ABC');
  if (!found.code) throw new Error(`У проекта ${found.name} нет кода. Выполни: aks project init --code ABC`);
  return found;
}

function findTask(db, project, taskId) {
  const id = String(taskId ?? '').trim().toUpperCase();
  if (!/^[A-Z]{3}-\d+$/.test(id)) throw new Error(`Нужен ID задачи вида ${project.code}-1 (получено: ${taskId ?? '—'})`);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND project_id = ?').get(id, project.id);
  if (!task) throw new Error(`Задача не найдена: ${id}`);
  return task;
}

function recordEvent(db, task, action, { from = null, to = null, score = null, note = null } = {}) {
  db.prepare('INSERT INTO task_events(task_id, action, from_status, to_status, score, note, created_at) VALUES(?,?,?,?,?,?,?)')
    .run(task.id, action, from, to, score, note, now());
}

export function startTask(db, { project, description }) {
  const text = validateDescription(description);
  return transaction(db, () => {
    const row = db.prepare('SELECT COALESCE(MAX(number), 0) AS last FROM tasks WHERE project_id = ?').get(project.id);
    const number = Number(row.last) + 1;
    const id = `${project.code}-${number}`;
    const timestamp = now();
    db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?)`).run(id, project.id, number, text, 'in_progress', timestamp, timestamp);
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    recordEvent(db, task, 'created', { to: 'in_progress' });
    return task;
  });
}

export function listTasks(db, project, { status = null } = {}) {
  if (status && !TASK_STATUSES[status]) throw new Error(`Неизвестный статус: ${status}. Допустимо: ${Object.keys(TASK_STATUSES).join(', ')}`);
  const rows = status
    ? db.prepare('SELECT * FROM tasks WHERE project_id = ? AND status = ? ORDER BY number').all(project.id, status)
    : db.prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY number').all(project.id);
  return rows;
}

export function getTask(db, project, taskId) {
  const task = findTask(db, project, taskId);
  const events = db.prepare('SELECT * FROM task_events WHERE task_id = ? ORDER BY id').all(task.id);
  return { ...task, events };
}

function applyStatus(db, task, status, { score = null, reportPath = null, qualityLevel = null, breakdown = null, note = null } = {}) {
  if (!TASK_STATUSES[status]) throw new Error(`Неизвестный статус: ${status}. Допустимо: ${Object.keys(TASK_STATUSES).join(', ')}`);
  if (task.status === status) {
    if (score !== null || reportPath !== null) {
      db.prepare('UPDATE tasks SET score = ?, report_path = ?, quality_level = ?, score_breakdown = ?, updated_at = ? WHERE id = ?')
        .run(score, reportPath ?? task.report_path, qualityLevel ?? task.quality_level, breakdown ?? task.score_breakdown, now(), task.id);
      return db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    }
    throw new Error(`Задача ${task.id} уже в статусе ${TASK_STATUSES[status]}`);
  }
  const allowed = TASK_TRANSITIONS[task.status] ?? [];
  if (!allowed.includes(status)) {
    const tail = isFinalStatus(task.status) ? ' Вернуть в работу: aks task reopen ' + task.id : '';
    throw new Error(`Нельзя перевести ${task.id} из «${TASK_STATUSES[task.status]}» в «${TASK_STATUSES[status]}».${tail}`);
  }
  const timestamp = now();
  const closedAt = isFinalStatus(status) ? timestamp : null;
  db.prepare(`UPDATE tasks SET status = ?, score = ?, report_path = ?, quality_level = ?, score_breakdown = ?, closed_at = ?, updated_at = ? WHERE id = ?`)
    .run(
      status,
      score ?? task.score,
      reportPath ?? task.report_path,
      qualityLevel ?? task.quality_level,
      breakdown ?? task.score_breakdown,
      closedAt,
      timestamp,
      task.id,
    );
  const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
  recordEvent(db, updated, `status:${status}`, { from: task.status, to: status, score, note });
  return updated;
}

export function setTaskStatus(db, { project, taskId, status, note = null }) {
  const task = findTask(db, project, taskId);
  return applyStatus(db, task, status, { note });
}

export function reopenTask(db, { project, taskId, note = null }) {
  const task = findTask(db, project, taskId);
  if (!isFinalStatus(task.status)) throw new Error(`Задача ${task.id} ещё не закрыта: ${TASK_STATUSES[task.status]}`);
  const timestamp = now();
  return transaction(db, () => {
    db.prepare('UPDATE tasks SET status = ?, score = NULL, score_breakdown = NULL, closed_at = NULL, updated_at = ? WHERE id = ?')
      .run('in_progress', timestamp, task.id);
    recordEvent(db, task, 'reopened', { from: task.status, to: 'in_progress', note });
    return db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
  });
}

export function qualitySettings(root) {
  const file = path.join(root, '.ai', 'QUALITY.md');
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { file, level: 1, pass: DEFAULT_PASS_SCORE, max: 10, exists: false };
  }
  const level = Number(text.match(/^quality-level:\s*(\d+)/m)?.[1] ?? 1);
  const pass = Number(text.match(/^pass:\s*(\d+)/m)?.[1] ?? DEFAULT_PASS_SCORE);
  const max = Number(text.match(/^max:\s*(\d+)/m)?.[1] ?? 10);
  return { file, level, pass, max, exists: true };
}

function reportFile(project, taskId) {
  return path.join(project.path, 'Reports', `${taskId}.md`);
}

export function completeTask(db, { project, taskId, score = null, report = null, breakdown = null }) {
  const task = findTask(db, project, taskId);
  if (score === null && report === null) {
    return applyStatus(db, task, 'done');
  }
  if (score === null) throw new Error('Отчёт без оценки не принимается: добавь --score 0..10');
  if (report === null) throw new Error('Оценка ставится только с отчётом: добавь --report (файл Reports/<id>.md)');
  const value = Number(score);
  if (!Number.isInteger(value) || value < 0 || value > 10) throw new Error(`Оценка должна быть целым числом 0..10 (получено: ${score})`);
  const expected = reportFile(project, taskId);
  const relative = path.posix.join('Reports', `${taskId}.md`);
  if (report !== true) {
    const given = path.resolve(project.path, String(report));
    if (given !== path.resolve(expected)) throw new Error(`Имя отчёта фиксировано: ${relative}`);
  }
  if (!fs.existsSync(expected)) throw new Error(`Отчёт не найден: ${relative}. Создай его: aks task report ${taskId}`);
  let parsedBreakdown = null;
  if (breakdown !== null && breakdown !== undefined && breakdown !== true) {
    try {
      parsedBreakdown = JSON.stringify(typeof breakdown === 'string' ? JSON.parse(breakdown) : breakdown);
    } catch {
      throw new Error('--breakdown должен быть JSON-объектом, например {"result":3,"tests":2}');
    }
  }
  const quality = qualitySettings(project.path);
  const status = value >= quality.pass ? 'done' : 'not_done';
  return applyStatus(db, task, status, {
    score: value,
    reportPath: relative,
    qualityLevel: quality.level,
    breakdown: parsedBreakdown,
    note: `${value}/${quality.max} (pass ${quality.pass})`,
  });
}

export function createReport(db, { project, taskId, force = false, dryRun = false }) {
  const task = findTask(db, project, taskId);
  const file = reportFile(project, task.id);
  const relative = path.posix.join('Reports', `${task.id}.md`);
  const exists = fs.existsSync(file);
  if (exists && !force) return { file, relative, action: 'kept' };
  const content = `# ${task.id}. ${task.description}

## 1. Зачем
Какую задачу решали и какой результат считался успехом.

## 2. Что делали и как
Что изменили, где правки (файлы, коммиты), как проверили.

## 3. Итог
Что получилось, что осталось, где смотреть результат.
Оценка: —/10. Порог: 5.
`;
  if (!dryRun) writeFileAtomic(file, content);
  return { file, relative, action: exists ? 'replaced' : 'created', dryRun };
}

export function renderTasks(project, tasks) {
  const lines = [
    `# Задачи проекта ${project.code}`,
    '',
    'Синхронизируется с AKS. Не редактировать вручную.',
    '',
    '| ID | Description | Status |',
    '|---|---|---|',
  ];
  for (const task of tasks) {
    const description = String(task.description).replace(/\|/g, '\\|');
    lines.push(`| ${task.id} | ${description} | ${TASK_STATUSES[task.status]} |`);
  }
  lines.push('');
  return lines.join('\n');
}

export function syncTasksFile(db, project, { dryRun = false } = {}) {
  if (!project.path) return { file: null, action: 'skipped', reason: 'у проекта нет пути' };
  const file = path.join(project.path, '.ai', 'TASKS.md');
  const content = renderTasks(project, listTasks(db, project));
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (current === content) return { file, action: 'kept' };
  if (!dryRun) writeFileAtomic(file, content);
  return { file, action: current === null ? 'created' : 'updated', dryRun };
}

export function taskSummary(db, project) {
  const rows = db.prepare('SELECT status, COUNT(*) AS count FROM tasks WHERE project_id = ? GROUP BY status').all(project.id);
  const total = rows.reduce((sum, row) => sum + Number(row.count), 0);
  return { total, byStatus: Object.fromEntries(rows.map((row) => [row.status, Number(row.count)])) };
}

export function formatTask(task) {
  const details = [];
  if (task.score !== null && task.score !== undefined) details.push(`оценка ${task.score}/10`);
  if (task.report_path) details.push(task.report_path);
  return `${task.id}  ${TASK_STATUSES[task.status]}  ${task.description}${details.length ? `  (${details.join(', ')})` : ''}`;
}

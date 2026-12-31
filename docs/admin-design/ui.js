(() => {
'use strict';

const EDITION = document.body.dataset.edition === 'bb' ? 'bb' : 'aks';
const isBB = EDITION === 'bb';
const by = (id) => document.getElementById(id);

/* ---------- icons ---------- */
const ICONS = {
  grid: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
  tasks: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6l1.2 1.2L7.4 5M4 12l1.2 1.2L7.4 11M4 18l1.2 1.2L7.4 17"/>',
  history: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
  memory: '<path d="M6 4h12v16l-6-4-6 4z"/>',
  skills: '<path d="M12 4l2.2 5.4L20 10l-4.4 3.4L16.8 19 12 16l-4.8 3 1.2-5.6L4 10l5.8-.6z"/>',
  strategy: '<path d="M5 20V5"/><path d="M5 5h11l-2.2 4 2.2 4H5"/>',
  modules: '<path d="M12 4l8 4-8 4-8-4z"/><path d="M4 12l8 4 8-4"/><path d="M4 16l8 4 8-4"/>',
  integrations: '<path d="M10 4v5M14 4v5M7 9h10v3a5 5 0 01-10 0z"/><path d="M12 17v3"/>',
  agents: '<circle cx="12" cy="7" r="3"/><path d="M5 20c1-3 4-5 7-5s6 2 7 5"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  left: '<path d="M15 6l-6 6 6 6"/>',
  check: '<path d="M5 12l4 4L19 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
  warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/>',
  doc: '<path d="M7 4h7l4 4v12H7z"/><path d="M14 4v4h4"/>',
  shield: '<path d="M12 4l7 3v5c0 4-3 6.5-7 8-4-1.5-7-4-7-8V7z"/><path d="M9 12l2 2 4-4"/>',
  spark: '<path d="M12 4v4M12 16v4M4 12h4M16 12h4M6.5 6.5l2.5 2.5M15 15l2.5 2.5M17.5 6.5L15 9M9 15l-2.5 2.5"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ICONS.grid}</svg>`;

/* ---------- helpers ---------- */
const esc = (v) => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const notesFor = (taskId) => pstate().notes.filter((n) => n.taskId === taskId);

const STATUS_CLASS = {
  'Блокировка': 'warn', 'В работе': 'info', 'На проверке': 'info', 'Готово': 'ok',
  'Активен': 'ok', 'Черновик': 'warn', 'Ожидает отправки': 'info', 'Конфликт': 'danger',
  'Предложено': '', 'Принято': 'ok', 'Отклонено': 'danger', 'Ожидается': '',
};
const pill = (text, cls) => `<span class="pill ${cls ?? STATUS_CLASS[text] ?? ''}">${esc(text)}</span>`;

const STATUS_ORDER = ['Блокировка', 'В работе', 'На проверке', 'Готово'];
const STATUS_COLOR = { 'Блокировка': '#d3a44a', 'В работе': '#62a6c4', 'На проверке': '#a9bdb1', 'Готово': '#71b083' };
const STATUS_SEG = { 'Блокировка': 'seg-warn', 'В работе': 'seg-info', 'На проверке': 'seg-neutral', 'Готово': 'seg-ok' };

/* ---------- data ---------- */
const doneEvidence = { stepDone: true, reviewDone: true, reportDone: true };
const workEvidence = { stepDone: false, reviewDone: false, reportDone: false };

const SKILLS = [
  { id: 'report-check', name: 'Проверка отчёта', scope: 'Проект Атлас', status: 'Активен',
    summary: 'Сверяет наличие отчёта, независимой проверки и решения владельца перед закрытием задачи.',
    body: '1. Откройте задачу и её основание в истории.\n2. Сверьте отчёт .ai/reports/<ID>.md и независимую проверку.\n3. Верните заключение в задачу; закрытие — отдельное действие.' },
  { id: 'import-check', name: 'Сверка импорта', scope: 'Проект Атлас', status: 'Черновик', draft: true,
    summary: 'Проверяет дату исходной сессии и сопоставляет названия проектов при импорте.',
    body: '1. Найдите исходную сессию.\n2. Сравните дату и название проекта.\n3. Зафиксируйте расхождение как препятствие.' },
  { id: 'release', name: 'Ручной релиз', scope: 'Глобальная', status: 'Активен',
    summary: 'Порядок проверки и публикации версии AKS.',
    body: '1. Запустите проверки.\n2. Сверьте отчёт и оценку качества.\n3. Публикация выполняется человеком.' },
];

function task(id, name, status, assignee, updated, opts = {}) {
  return {
    id, name, status, assignee, updated,
    desc: opts.desc || '',
    reason: opts.reason || '',
    sourceMsg: opts.sourceMsg === undefined ? '12' : opts.sourceMsg,
    evidence: opts.evidence || ['step', 'review', 'report'],
    stepDone: opts.stepDone ?? false,
    reviewDone: opts.reviewDone ?? false,
    reportDone: opts.reportDone ?? false,
    customEvidence: opts.customEvidence || [],
  };
}

const PROJECTS = {
  atlas: {
    label: 'Атлас', code: 'ATL', binding: 'p_atlas · локальный проект',
    messageOrder: ['12', '3'],
    messages: {
      '12': { title: 'Обсуждение с владельцем', agent: 'Оркестратор', session: 'sess_1042', date: 'Сегодня, 09:12',
        locator: 'aks://history/sess_1042/msg/12', available: true, taskId: 'ATL-41',
        text: 'В итоговом отчёте нужны ссылка на проверку и решение владельца. Без них закрывать задачу нельзя.' },
      '3': { title: 'Проверка итогового отчёта', agent: 'Проверяющий', session: 'sess_1038', date: 'Вчера, 18:40',
        locator: 'aks://history/sess_1038/msg/3', available: true, taskId: 'ATL-44',
        text: 'Состав доказательств соответствует этапу 1. Независимая проверка ещё не приложена.' },
    },
    proposed: { id: 'mem_57', title: 'Решение о содержании отчёта', text: 'В итоговом отчёте нужны ссылка на проверку и решение владельца. Без них закрывать задачу нельзя.',
      type: 'Решение', rev: 'r3', messageId: '12' },
    records: [
      { id: 'mem_31', title: 'Формат итогового отчёта', scope: 'Проект Атлас', type: 'Решение', rev: 'r2', source: 'Обсуждение с владельцем · сообщение 12' },
      { id: 'mem_12', title: 'Стиль проверки импорта', scope: 'Глобальная', type: 'Правило', rev: 'r1', source: 'Установленная практика' },
    ],
    tasks: [
      task('ATL-41', 'Согласовать формат отчёта', 'Блокировка', 'Владелец', '2 часа назад', {
        desc: 'Владелец должен подтвердить состав доказательств перед завершением задачи.',
        reason: 'Владелец должен подтвердить состав доказательств и решение о формате отчёта.',
        evidence: ['step', 'decision', 'review', 'report'] }),
      task('ATL-42', 'Проверить импорт истории', 'В работе', 'Оркестратор', 'вчера', {
        desc: 'Сверить даты и источники перенесённых сессий.', stepDone: true }),
      task('ATL-43', 'Собрать основания решения', 'Готово', 'Проверяющий', '2 дня назад', {
        desc: 'Связать обсуждения и проверки с решением.', ...doneEvidence }),
      task('ATL-44', 'Проверить итог исследования', 'На проверке', 'Проверяющий', 'сегодня', {
        desc: 'Независимая проверка результатов исследования.', sourceMsg: '3', stepDone: true, reportDone: true,
        evidence: ['step', 'reviewLink', 'review', 'report'],
        customEvidence: [{ label: 'Ссылка на проверку', done: true }] }),
      task('ATL-45', 'Разобрать конфликт привязки', 'Блокировка', 'Владелец', 'вчера', {
        desc: 'Конфликт привязки проекта мешает записи.',
        reason: 'Привязка проекта неоднозначна: найдены два хоста.',
        evidence: [{ label: 'Привязка подтверждена', done: false }, 'step'] }),
      task('ATL-46', 'Обновить профиль модулей', 'В работе', 'Оркестратор', '3 часа назад', {
        desc: 'Проверить эффективное состояние модулей проекта перед изменением.' }),
      task('ATL-47', 'Проверить навык отчёта', 'В работе', 'Исполнитель', 'сегодня', {
        desc: 'Убедиться, что тексты навыка и ссылки на граф актуальны.', stepDone: true }),
      task('ATL-48', 'Закрыть этап 1', 'Готово', 'Оркестратор', 'вчера', {
        desc: 'Этап восстановления контекста завершён.', ...doneEvidence }),
      task('ATL-49', 'Описать критерий проверки', 'Готово', 'Проверяющий', '3 дня назад', {
        desc: 'Критерий выхода этапа записан в STRATEGY.md.', ...doneEvidence }),
    ],
  },
  archive: {
    label: 'Атлас · архивный импорт', code: 'IMP', binding: 'p_atlas_archive · импорт',
    messageOrder: ['12', '7'],
    messages: {
      '12': { title: 'Сверка импорта', agent: 'Оркестратор', session: 'sess_0971', date: '14 декабря, 11:05',
        locator: 'aks://history/sess_0971/msg/12', available: true, taskId: 'IMP-41',
        text: 'Перед импортом подтвердите дату исходной сессии: в выгрузке указано два разных дня.' },
      '7': { title: 'Архивная переписка', agent: 'Импорт', session: 'sess_0302', date: '3 ноября, 16:20',
        locator: 'aks://history/sess_0302/msg/7', available: false, taskId: null, text: '' },
    },
    proposed: { id: 'mem_61', title: 'Подтвердить дату исходной сессии', text: 'Перед импортом подтвердите дату исходной сессии: в выгрузке указано два разных дня.',
      type: 'Решение', rev: 'r1', messageId: '12' },
    records: [
      { id: 'mem_44', title: 'Дата исходной сессии', scope: 'Проект Атлас · архивный импорт', type: 'Факт', rev: 'r1', source: 'Сверка импорта · сообщение 12' },
    ],
    tasks: [
      task('IMP-41', 'Сверить источник импорта', 'Блокировка', 'Владелец', '2 часа назад', {
        desc: 'Перед импортом нужно подтвердить дату исходной сессии.',
        reason: 'Нужна сверка даты исходной сессии.',
        evidence: ['step', 'decision', 'review', 'report'] }),
      task('IMP-42', 'Перенести решения в память', 'В работе', 'Оркестратор', 'вчера', {
        desc: 'Перенести подтверждённые решения в память проекта.', stepDone: true }),
      task('IMP-43', 'Сверить названия проектов', 'Готово', 'Проверяющий', '2 дня назад', {
        desc: 'Названия проектов сопоставлены.', ...doneEvidence }),
      task('IMP-44', 'Проверить историю импорта', 'На проверке', 'Проверяющий', 'сегодня', {
        desc: 'Независимая проверка перенесённой истории.', stepDone: true, reportDone: true,
        evidence: ['step', 'reviewLink', 'review', 'report'],
        customEvidence: [{ label: 'Ссылка на проверку', done: true }] }),
      task('IMP-45', 'Разобрать старые роли', 'Блокировка', 'Владелец', 'вчера', {
        desc: 'Прежняя роль не содержит касту.',
        reason: 'У прежней роли не назначена каста — требуется разбор движком.',
        evidence: [{ label: 'Каста назначена', done: false }, 'step'] }),
      task('IMP-46', 'Обновить описание этапа', 'В работе', 'Оркестратор', '3 часа назад', {
        desc: 'Описание этапа импорта нужно дополнить.' }),
      task('IMP-47', 'Проверить записи памяти', 'В работе', 'Исполнитель', 'сегодня', {
        desc: 'Сверить перенесённые записи с источником.', stepDone: true }),
      task('IMP-48', 'Закрыть импорт', 'Готово', 'Оркестратор', 'вчера', {
        desc: 'Импорт завершён.', ...doneEvidence }),
      task('IMP-49', 'Проверить ссылки на сообщения', 'Готово', 'Проверяющий', '3 дня назад', {
        desc: 'Ссылки на точные сообщения доступны.', ...doneEvidence }),
    ],
  },
};

const MEMORY_TYPES = { decision: 'Решение', rule: 'Правило', fact: 'Факт' };

const AGENT_ROLES = {
  worker: { label: 'Исполнитель', cast: 'workers', limits: 'Ограниченное задание; без изменения стратегии и ролей.' },
  reviewer: { label: 'Проверяющий', cast: 'workers', limits: 'Независимая проверка; возвращает заключение в задачу.' },
  planner: { label: 'Планировщик', cast: 'management', limits: 'Работает в пределах своей роли; без изменения стратегии.' },
};

/* ---------- state ---------- */
const STORE_KEY = `aks-admin-v2-${EDITION}`;
let data = {};
try { data = JSON.parse(sessionStorage.getItem(STORE_KEY)) || {}; } catch { data = {}; }
function persist() { try { sessionStorage.setItem(STORE_KEY, JSON.stringify(data)); } catch { /* no storage */ } }

const defaultRecordDraft = () => ({ title: '', text: '', type: 'decision', scope: 'project', ack: false });
const defaultAgent = () => ({ step: 0, role: 'worker', goal: 'Проверить итог исследования и вернуть заключение в ATL-44.', attempt: 'att_7f3a21', interaction: 'pending', offline: false, outputRead: false, returned: false });

let page = 'Обзор';
let filter = '';
let previous = 'Обзор';
let activeTask = null;
let activeMessage = null;
let activeSkill = null;
let createOrigin = 'Задачи';
let msgBack = 'История';
let taskBackScroll = 0;
let msgBackScroll = 0;

let ui = {
  feedback: '', feedbackError: false, errors: {},
  draftNote: '', draftAssignee: 'Владелец',
  taskPreview: null, receipt: null, completion: null,
  createTask: null, createdTask: null,
  recordOpen: false, recordDraft: defaultRecordDraft(), recordError: '',
  modulePreview: null,
  astra: 0,
  agentPerm: 'operator',
  agent: defaultAgent(),
};

const pkey = () => (by('project') && by('project').value) || 'atlas';
const meta = () => PROJECTS[pkey()];
function pstate() {
  const k = pkey();
  const s = data[k] || (data[k] = {});
  if (!Array.isArray(s.notes)) s.notes = [];
  if (s.decision === undefined) s.decision = null;
  if (s.graphOff === undefined) s.graphOff = false;
  if (!s.profile) s.profile = 'Базовый';
  if (!Array.isArray(s.extraTasks)) s.extraTasks = [];
  if (!Array.isArray(s.records)) s.records = [];
  if (!s.assignees) s.assignees = {};
  return s;
}

function allTasks() {
  const st = pstate();
  return [...meta().tasks, ...st.extraTasks].map((t) => ({ ...t, assignee: st.assignees[t.id] || t.assignee }));
}
const taskById = (id) => allTasks().find((t) => t.id === id);
const taskBySource = (msgId) => allTasks().find((t) => t.sourceMsg === msgId);

function evidenceFor(t) {
  const notes = notesFor(t.id);
  const list = (t.evidence || ['step', 'review', 'report']).map((it) => {
    if (typeof it === 'object') return { label: it.label, ok: !!it.done };
    if (it === 'step') return { label: 'Следующий шаг записан', ok: notes.length > 0 || !!t.stepDone };
    if (it === 'decision') return { label: 'Решение владельца о составе доказательств', ok: pstate().decision === 'accepted' };
    if (it === 'review') return { label: 'Независимая проверка', ok: !!t.reviewDone };
    if (it === 'report') return { label: `Отчёт .ai/reports/${t.id}.md`, ok: !!t.reportDone };
    if (it === 'reviewLink') return { label: 'Ссылка на проверку', ok: (t.customEvidence || []).some((c) => c.label === 'Ссылка на проверку' && c.done) };
    return { label: String(it), ok: false };
  });
  (t.customEvidence || []).forEach((c) => {
    if (!list.some((x) => x.label === c.label)) list.push({ label: c.label, ok: !!c.done });
  });
  return list;
}

function completionFor(t) {
  const ev = evidenceFor(t);
  const missing = ev.filter((x) => !x.ok).map((x) => x.label);
  if (t.status === 'Готово') return { ok: true, missing: [], blocked: '', note: 'Задача уже завершена. Действий не требуется.' };
  if (missing.length === 0 && !t.reason) return { ok: true, missing: [], blocked: '', note: 'Условия выполнены. Задача готова к закрытию.' };
  return {
    ok: false,
    blocked: t.status === 'Блокировка' ? t.reason : '',
    missing,
    report: `.ai/reports/${t.id}.md`,
    note: 'Ядро AKS отклонило закрытие задачи.',
  };
}

function memoryRecords() {
  const st = pstate();
  const list = [...meta().records, ...st.records];
  if (st.decision === 'accepted') {
    const pr = meta().proposed;
    list.push({ id: pr.id, title: pr.title, scope: `Проект ${meta().label}`, type: pr.type, rev: 'r4', source: 'Обсуждение с владельцем · сообщение ' + pr.messageId });
  }
  return list;
}

/* ---------- navigation ---------- */
const NAV = [
  { label: 'Рабочая область', items: [['Обзор', 'grid'], ['Задачи', 'tasks'], ['История', 'history']] },
  { label: 'Знания', items: [['Память', 'memory'], ['Навыки', 'skills'], ['Стратегия', 'strategy']] },
  { label: 'Управление', items: isBB ? [['Модули', 'modules'], ['Интеграции', 'integrations'], ['Агенты', 'agents']] : [['Модули', 'modules'], ['Интеграции', 'integrations']] },
];
const activeNav = () => ({ 'Задача': 'Задачи', 'Новая задача': 'Задачи', 'Сообщение': 'История', 'Навык': 'Навыки' }[page] || page);

function navCount(name) {
  if (name === 'Задачи') return allTasks().filter((t) => t.status !== 'Готово').length;
  if (name === 'Память') return pstate().decision === null ? 1 : 0;
  return 0;
}

function renderSidebar() {
  const sidebar = by('sidebar');
  const open = sidebar.classList.contains('open');
  const m = meta();
  const navHtml = NAV.map((group) => `<div class="nav-label">${esc(group.label)}</div>` + group.items.map(([name, ic]) => {
    const count = navCount(name);
    return `<button class="nav-item" data-do="nav" data-id="${esc(name)}" ${activeNav() === name ? 'aria-current="page"' : ''}>${icon(ic)}<span>${esc(name)}</span>${count ? `<span class="nav-count">${count}</span>` : ''}</button>`;
  }).join('')).join('');
  sidebar.innerHTML = `
    <div class="brand">
      <span class="brand-mark" aria-hidden="true">✳</span>
      <span class="brand-text"><strong>AKS</strong><span>${isBB ? 'панель BB' : 'локальный AKS'}</span></span>
      <button class="btn small menu-btn" id="menu-btn" aria-expanded="${open}" aria-controls="side-body">Разделы</button>
    </div>
    <div class="side-body" id="side-body">
      <nav aria-label="Разделы">${navHtml}</nav>
      <div class="sidebar-foot">
        <div class="context-box">
          <div class="context-row"><span class="live-dot ${isBB ? 'alt' : ''}"></span><div><strong>${isBB ? 'Хост · workstation' : 'Локальное хранилище'}</strong><span>${isBB ? 'Исполнение на хосте проекта' : 'Файлы и база на этой машине'}</span></div></div>
          <div class="context-row"><span class="live-dot"></span><div><strong>${esc(m.label)}</strong><span>Привязка · ${esc(m.binding)}</span></div></div>
          <div class="context-row"><span class="live-dot"></span><div><strong>Оператор</strong><span>${isBB ? 'Права BB проверяются по операции' : 'Полный доступ AKS'}</span></div></div>
        </div>
      </div>
    </div>`;
}

function renderTopbarStatic() {
  by('topbar').innerHTML = `
    <div class="crumbs" id="crumbs"></div>
    <div class="topbar-right">
      <label class="field-inline">Проект
        <select class="select" id="project" aria-label="Проект">
          <option value="atlas">Атлас</option>
          <option value="archive">Атлас · архивный импорт</option>
        </select>
      </label>
      <span class="chip accent">${isBB ? 'BB · workstation' : 'Локальный AKS'}</span>
      <span class="chip">Демо-данные</span>
    </div>`;
}

/* ---------- shared page pieces ---------- */
function pageHead({ eyebrow, title, lead, actions = '' }) {
  return `<div class="page-head">
    <div><div class="eyebrow">${esc(eyebrow)}</div><h1 id="page-title" tabindex="-1">${esc(title)}</h1><p class="lead">${esc(lead)}</p></div>
    ${actions ? `<div class="page-actions">${actions}</div>` : ''}
  </div>`;
}
const backButton = (label, action = 'back') => `<div class="back-link"><button class="btn subtle small" data-do="${action}">${icon('left')}${esc(label)}</button></div>`;
const kv = (rows) => `<div class="kv">${rows.map(([k, v]) => `<div class="kv-row"><span>${esc(k)}</span><div>${v}</div></div>`).join('')}</div>`;
const cardHead = (title, ic, right = '', sub = '') => `<div class="card-head">${ic ? `<span class="icon-chip">${icon(ic)}</span>` : ''}<h2>${esc(title)}</h2>${right ? `<div class="right">${right}</div>` : ''}</div>${sub ? `<p class="sub">${esc(sub)}</p>` : ''}`;

/* ---------- overview ---------- */
function renderOverview() {
  const t = allTasks();
  const counts = Object.fromEntries(STATUS_ORDER.map((s) => [s, t.filter((x) => x.status === s).length]));
  const blocked = t.filter((x) => x.status === 'Блокировка');
  const attention = [...t.filter((x) => x.status === 'Блокировка'), ...t.filter((x) => x.status === 'На проверке')].slice(0, 4);
  const latestNote = pstate().notes[pstate().notes.length - 1];
  const noteTask = latestNote ? (t.find((x) => x.id === latestNote.taskId) || null) : null;
  const focusTask = blocked[0] || t[0];

  let nextHtml;
  if (latestNote && noteTask) {
    nextHtml = `<div class="callout">
      <span class="pill info">Сохранено</span> <span class="small muted">${esc(noteTask.id)} · ${esc(noteTask.name)}</span>
      <b>${esc(latestNote.text)}</b>
      <p>Ответственный: ${esc(latestNote.assignee)} · сохранено ${esc(latestNote.time)}</p>
      <button class="btn primary" data-do="openTask" data-id="${esc(noteTask.id)}">Открыть задачу ${icon('arrow')}</button>
    </div>`;
  } else if (focusTask) {
    nextHtml = `<div class="callout ${focusTask.status === 'Блокировка' ? 'warn' : ''}">
      ${pill(focusTask.status)} <span class="small muted">${esc(focusTask.id)}</span>
      <b>${esc(focusTask.name)}</b>
      <p>${esc(focusTask.reason || focusTask.desc || 'Откройте задачу и зафиксируйте следующий шаг.')}</p>
      <button class="btn primary" data-do="openTask" data-id="${esc(focusTask.id)}">Разобрать ${esc(focusTask.id)} ${icon('arrow')}</button>
    </div>`;
  } else {
    nextHtml = '<p class="muted">Задач в проекте нет. Создайте первую задачу.</p>';
  }

  const attentionHtml = attention.length
    ? attention.map((x) => `<div class="list-row">
        <span class="status-dot ${STATUS_CLASS[x.status] || ''}"></span>
        <div class="list-main"><button class="list-title" data-do="openTask" data-id="${esc(x.id)}">${esc(x.name)}</button>
        <div class="list-meta">${esc(x.id)} · ${esc(x.assignee)} · обновлено ${esc(x.updated)}</div></div>
        ${pill(x.status)}
      </div>`).join('')
    : '<p class="muted">Нет задач, требующих решения.</p>';

  const distSegments = STATUS_ORDER.filter((s) => counts[s] > 0).map((s) =>
    `<button class="${STATUS_SEG[s]}" style="flex:${counts[s]}" data-do="metricFilter" data-id="${esc(s)}" aria-label="${esc(s)}: ${counts[s]}" title="${esc(s)}: ${counts[s]}"></button>`).join('');
  const legend = STATUS_ORDER.map((s) => `<button class="legend-btn" data-do="metricFilter" data-id="${esc(s)}"><span class="legend-swatch" style="background:${STATUS_COLOR[s]}"></span>${esc(s)} <b class="mono">${counts[s]}</b></button>`).join('');
  const distText = `Всего ${t.length} задач: ` + STATUS_ORDER.map((s) => `${s} — ${counts[s]}`).join(', ') + '.';

  const tableRows = t.map((x) => `<tr>
    <td><span class="id">${esc(x.id)}</span><button class="list-title" data-do="openTask" data-id="${esc(x.id)}">${esc(x.name)}</button></td>
    <td class="hide-sm">${esc(x.assignee)}</td>
    <td class="hide-sm muted">${esc(x.updated)}</td>
    <td>${pill(x.status)}</td>
  </tr>`).join('');

  return pageHead({
    eyebrow: 'Понедельник, 28 декабря',
    title: 'Обзор проекта',
    lead: 'Задачи, решения и знания в одном месте.',
    actions: `<button class="btn primary" data-do="newTask">${icon('plus')} Новая задача</button>`,
  }) + `
  <div class="metrics">
    <button class="metric" data-do="metricFilter" data-id="all"><div class="label">Всего задач ${icon('arrow')}</div><strong>${String(t.length).padStart(2, '0')}</strong><small>В текущем проекте</small></button>
    <button class="metric info-stripe" data-do="metricFilter" data-id="В работе"><div class="label">В работе ${icon('clock')}</div><strong>${String(counts['В работе']).padStart(2, '0')}</strong><small>${counts['В работе'] ? 'Обновлены сегодня или вчера' : 'Нет задач в работе'}</small></button>
    <button class="metric warn-stripe" data-do="metricFilter" data-id="Блокировка"><div class="label">Нужны решения ${icon('warn')}</div><strong>${String(counts['Блокировка']).padStart(2, '0')}</strong><small>${blocked.length ? 'Задачи заблокированы' : 'Блокировок нет'}</small></button>
    <button class="metric ok-stripe" data-do="metricFilter" data-id="Готово"><div class="label">Выполнено ${icon('check')}</div><strong>${String(counts['Готово']).padStart(2, '0')}</strong><small>За последние 30 дней</small></button>
  </div>
  <div class="cols" style="margin-top:16px">
    <section class="card">
      ${cardHead('Следующий шаг', 'arrow', '', 'Вернитесь к работе с сохранённого места')}
      ${nextHtml}
      ${blocked.length > 1 ? `<button class="link-btn" data-do="metricFilter" data-id="Блокировка">Показать все заблокированные →</button>` : ''}
    </section>
    <section class="card">
      ${cardHead('Требуют внимания', 'warn', '', 'Сначала задачи, которым нужно ваше решение')}
      ${attentionHtml}
    </section>
  </div>
  <section class="card" style="margin-top:16px">
    ${cardHead('Задачи проекта', 'tasks', `<span class="small faint">Текущий снимок · ${t.length} задач</span>`, '')}
    <div class="dist" role="img" aria-label="${esc(distText)}">${distSegments}</div>
    <div class="dist-legend">${legend}</div>
    <p class="dist-text">${esc(distText)}</p>
    <div class="table-wrap"><table class="tbl">
      <thead><tr><th>Задача</th><th class="hide-sm">Ответственный</th><th class="hide-sm">Обновлено</th><th>Статус</th></tr></thead>
      <tbody>${tableRows}</tbody>
    </table></div>
  </section>
  <p class="notice">Демонстрационные данные · изменения сохраняются в этой вкладке${isBB ? ' · Хост workstation открывает запуск агентов по правам' : ''}.</p>`;
}

/* ---------- tasks list ---------- */
function renderTasks() {
  const t = allTasks();
  const counts = Object.fromEntries(STATUS_ORDER.map((s) => [s, t.filter((x) => x.status === s).length]));
  const chips = ['Все', ...STATUS_ORDER].map((s) => {
    const active = (filter || 'Все') === s;
    const n = s === 'Все' ? t.length : counts[s];
    return `<button class="chip-btn" data-do="setFilter" data-id="${esc(s)}" aria-pressed="${active}">${esc(s)}<span class="n">${n}</span></button>`;
  }).join('');
  const rows = t.filter((x) => !filter || x.status === filter);
  const table = rows.length
    ? `<div class="table-wrap"><table class="tbl">
        <thead><tr><th>Задача</th><th class="hide-sm">Ответственный</th><th class="hide-sm">Обновлено</th><th>Статус</th></tr></thead>
        <tbody>${rows.map((x) => `<tr>
          <td><span class="id">${esc(x.id)}</span><button class="list-title" data-do="openTask" data-id="${esc(x.id)}">${esc(x.name)}</button></td>
          <td class="hide-sm">${esc(x.assignee)}</td>
          <td class="hide-sm muted">${esc(x.updated)}</td>
          <td>${pill(x.status)}</td>
        </tr>`).join('')}</tbody>
      </table></div>`
    : `<div class="callout"><b>В выборке нет задач</b><p>Снимите фильтр, чтобы увидеть все задачи проекта.</p><button class="btn" data-do="setFilter" data-id="Все">Снять фильтр</button></div>`;

  return pageHead({
    eyebrow: 'Работа',
    title: 'Задачи',
    lead: 'Фильтруйте выборку, открывайте основание и фиксируйте следующий шаг.',
    actions: `<button class="btn primary" data-do="newTask">${icon('plus')} Новая задача</button>`,
  }) + `
  <div class="chips" role="group" aria-label="Фильтр по состоянию">${chips}</div>
  <section class="card white">${table}</section>
  <p class="notice">Фильтр сохраняется при возврате из карточки задачи.</p>`;
}

/* ---------- task detail ---------- */
function taskStepper(t) {
  const labels = ['Создана', 'В работе', 'Проверка', 'Готово'];
  let current = 1;
  let warn = false;
  if (t.status === 'В работе') current = 1;
  else if (t.status === 'На проверке') current = 2;
  else if (t.status === 'Готово') current = 3;
  else if (t.status === 'Блокировка') { current = 1; warn = true; }
  return labels.map((label, i) => {
    let cls = '';
    if (t.status === 'Готово') cls = 'done';
    else if (i < current) cls = 'done';
    else if (i === current) cls = warn ? 'current warn' : 'current';
    return `<div class="step ${cls}" ${i === current ? 'aria-current="step"' : ''}><span>${esc(label)}</span></div>`;
  }).join('');
}

function renderTask(id) {
  const t = taskById(id);
  if (!t) return pageHead({ eyebrow: 'Работа', title: 'Задача не найдена', lead: 'Выберите задачу из списка.' }) + `<button class="btn" data-do="nav" data-id="Задачи">К списку задач</button>`;
  activeTask = t.id;
  const notes = notesFor(t.id).slice().reverse();
  const ev = evidenceFor(t);
  const msg = t.sourceMsg ? meta().messages[t.sourceMsg] : null;
  const preview = ui.taskPreview && ui.taskPreview.taskId === t.id ? ui.taskPreview : null;
  const receipt = ui.receipt && ui.receipt.taskId === t.id ? ui.receipt : null;
  const completion = ui.completion && ui.completion.taskId === t.id ? ui.completion : null;

  const sourceBlock = msg
    ? `<div class="callout" style="margin-top:0">
        <span class="small faint">Основание · ${esc(msg.title)} · сообщение ${esc(t.sourceMsg)}</span>
        <p>${esc(msg.text)}</p>
        <button class="btn subtle small" data-do="openMsg" data-id="${esc(t.sourceMsg)}">${icon('doc')} Открыть основание в истории</button>
      </div>`
    : `<p class="small muted" style="margin-top:0">Задача создана вручную — основание в истории не привязано.</p>`;

  const savedNotes = notes.length
    ? `<div style="margin-bottom:14px">${notes.map((n) => `<div class="list-row">
        <span class="status-dot"></span>
        <div class="list-main"><div class="list-title">${esc(n.text)}</div>
        <div class="list-meta">${esc(n.assignee)} · ${esc(n.time)} · запись ${esc(n.recId)}</div></div>
        <span class="pill ok">Сохранено</span>
      </div>`).join('')}</div>`
    : '';

  const formHtml = preview
    ? `<div class="card white" style="margin-top:14px">
        ${cardHead('Проверьте перед сохранением', 'check')}
        <h3 id="preview-title" tabindex="-1" class="small muted" style="margin:0 0 10px;font-weight:500">Данные будут записаны в задачу после подтверждения.</h3>
        ${kv([
          ['Задача', `${esc(t.id)} · ${esc(t.name)}`],
          ['Ответственный', esc(preview.assignee)],
          ['Следующий шаг', esc(preview.text)],
          ['Основание', msg ? `Сообщение ${esc(t.sourceMsg)} · ${esc(msg.title)}` : 'Без привязки к истории'],
          ['Последствия', 'Изменится только задача и ответственный. История и память не изменятся без отдельного решения.'],
        ])}
        <div class="btn-row">
          <button class="btn" data-do="previewBack">← Назад</button>
          <button class="btn primary" data-do="previewConfirm">Подтвердить сохранение</button>
        </div>
      </div>`
    : `<div style="margin-top:14px">
        <div class="field">
          <label for="note">Следующий шаг</label>
          <textarea class="input" id="note" placeholder="Что сделать и чем подтвердить результат?">${esc(ui.draftNote)}</textarea>
          ${ui.errors.note ? `<div class="inline-error">${esc(ui.errors.note)}</div>` : ''}
        </div>
        <div class="field">
          <label for="assigneeSelect">Ответственный</label>
          <select class="input" id="assigneeSelect">
            ${['Владелец', 'Проверяющий', 'Оркестратор', 'Исполнитель'].map((a) => `<option ${ui.draftAssignee === a ? 'selected' : ''}>${a}</option>`).join('')}
          </select>
        </div>
        <div class="btn-row">
          <button class="btn primary" data-do="previewNote">Проверить и сохранить</button>
          ${msg ? `<button class="btn subtle small" data-do="openMsg" data-id="${esc(t.sourceMsg)}">Открыть основание</button>` : ''}
        </div>
      </div>`;

  const receiptHtml = receipt
    ? `<div class="receipt" id="receipt">
        <div class="receipt-head"><span class="receipt-icon">${icon('check')}</span><span id="receipt-title" tabindex="-1">Следующий шаг сохранён</span></div>
        ${kv([
          ['ID записи', esc(receipt.recId)],
          ['Задача', `${esc(t.id)} · ${esc(t.name)}`],
          ['Ответственный', esc(receipt.assignee)],
          ['Время', esc(receipt.time)],
        ])}
        <div class="small muted" style="margin-top:10px;font-weight:600">Связанные объекты</div>
        <div class="doc-list">
          <div class="doc-row"><span class="doc-icon">ЗД</span><div class="doc-main"><b>${esc(t.id)} · ${esc(t.name)}</b><small>Карточка задачи обновлена</small></div><span class="pill ok">Открыта</span></div>
          ${msg ? `<div class="doc-row"><span class="doc-icon">ИС</span><div class="doc-main"><b>Сообщение ${esc(t.sourceMsg)} · ${esc(msg.title)}</b><small>${esc(msg.locator)}</small></div><button class="btn subtle small" data-do="openMsg" data-id="${esc(t.sourceMsg)}">Открыть</button></div>` : ''}
          <div class="doc-row"><span class="doc-icon">ПМ</span><div class="doc-main"><b>«${esc(meta().proposed.title)}»</b><small>${pstate().decision === null ? 'Предложение памяти ждёт решения' : pstate().decision === 'accepted' ? 'Принято в память проекта' : 'Отклонено'}</small></div><button class="btn subtle small" data-do="nav" data-id="Память">К памяти</button></div>
        </div>
        <div class="btn-row"><button class="btn subtle small" data-do="dismissReceipt">Скрыть</button></div>
      </div>`
    : '';

  const completionHtml = completion
    ? `<div class="callout ${completion.ok ? 'success' : 'warn'}" style="margin-bottom:0">
        <b id="completion-title" tabindex="-1">${completion.ok ? 'Ответ ядра AKS' : 'Ядро AKS отклонило закрытие'}</b>
        ${completion.blocked ? `<p>Препятствие не снято: ${esc(completion.blocked)}</p>` : ''}
        ${completion.missing && completion.missing.length ? `<div class="small" style="font-weight:600;margin-top:4px">Недостающие доказательства:</div><ul>${completion.missing.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : ''}
        ${completion.ok ? `<p>${esc(completion.note)}</p>` : `<p>Для закрытия нужны отчёт .ai/reports/${esc(t.id)}.md, независимая проверка и снятие препятствия.</p>`}
        <button class="btn subtle small" data-do="dismissCompletion">Понятно</button>
      </div>`
    : '';

  const journalRows = [
    { text: 'Задача создана', meta: `${t.id} · ${meta().label}` },
    { text: `Состояние: ${t.status}`, meta: `Обновлено ${t.updated}${t.reason ? ' · есть препятствие' : ''}` },
    ...notes.map((n) => ({ text: 'Сохранён следующий шаг', meta: `${n.assignee} · ${n.time} · ${n.recId}` })),
  ];

  return backButton(`Назад: ${previous === 'Обзор' ? 'Обзор' : previous === 'Задачи' ? 'Задачи' : previous}`) + pageHead({
    eyebrow: `Работа · ${t.id}`,
    title: t.name,
    lead: t.desc || 'Карточка задачи, основание и передача работы.',
  }) + `
  <div class="card white stepper-card" style="margin-bottom:16px">
    <div class="stepper" aria-label="Этапы задачи">${taskStepper(t)}</div>
  </div>
  ${t.reason ? `<div class="callout warn" style="margin-top:0;margin-bottom:16px"><b>Препятствие</b><p style="margin-bottom:0">${esc(t.reason)}</p></div>` : ''}
  <div class="two-col">
    <div>
      <section class="card">
        ${cardHead('Передача работы', 'arrow', '', 'Зафиксируйте следующий шаг и ответственного')}
        ${sourceBlock}
        ${savedNotes}
        ${formHtml}
        ${receiptHtml}
      </section>
    </div>
    <div class="stack">
      <section class="card">
        ${cardHead('Состояние', 'shield', pill(t.status))}
        ${kv([
          ['Задача', esc(t.id)],
          ['Ответственный', esc(t.assignee)],
          ['Обновлено', esc(t.updated)],
          ['Препятствие', t.reason ? esc(t.reason) : 'Нет'],
          ['Исполнение', isBB && t.status !== 'Готово' ? 'Доступно в панели BB по правам' : isBB ? 'Не требуется' : 'Локально, без BB'],
        ])}
        <div class="btn-row"><button class="btn" data-do="requestDone" data-id="${esc(t.id)}">Запросить завершение</button></div>
        ${completionHtml}
      </section>
      <section class="card">
        ${cardHead('Доказательства', 'doc', '', 'Проверяются ядром при запросе завершения')}
        <ul class="checklist">${ev.map((e) => `<li class="check-item">
          <span class="check-mark ${e.ok ? 'ok' : 'miss'}" aria-hidden="true">${e.ok ? '✓' : '!'}</span>
          <div><span>${esc(e.label)}</span><small>${e.ok ? 'Есть' : 'Не хватает'}</small></div>
        </li>`).join('')}</ul>
      </section>
      <section class="card">
        ${cardHead('Журнал', 'clock')}
        ${journalRows.slice().reverse().map((j) => `<div class="list-row"><span class="status-dot neutral"></span><div class="list-main"><div class="list-title" style="font-weight:500;font-size:13px">${esc(j.text)}</div><div class="list-meta">${esc(j.meta)}</div></div></div>`).join('')}
      </section>
    </div>
  </div>`;
}

/* ---------- new task flow ---------- */
function startNewTask() {
  createOrigin = activeNav() === 'Обзор' ? 'Обзор' : 'Задачи';
  ui.createTask = { step: 0, type: 'task', name: '', desc: '', assignee: 'Оркестратор', reason: '' };
  ui.createdTask = null;
  ui.errors = {};
  ui.feedback = '';
  go('Новая задача');
}

function createStepper(step) {
  const labels = ['Тип', 'Описание', 'Проверка', 'Готово'];
  return `<div class="card white stepper-card" style="margin-bottom:16px"><div class="stepper">${labels.map((l, i) => {
    const cls = i < step ? 'done' : i === step ? 'current' : '';
    return `<div class="step ${cls}" ${i === step ? 'aria-current="step"' : ''}><span>${l}</span></div>`;
  }).join('')}</div></div>`;
}

function renderNewTask() {
  const ct = ui.createTask;
  if (!ct) { ui.createTask = { step: 0, type: 'task', name: '', desc: '', assignee: 'Оркестратор', reason: '' }; return renderNewTask(); }
  let body = '';
  if (ct.step === 0) {
    body = `<section class="card white">
      ${cardHead('Выберите тип задачи', 'plus', '', 'Тип определяет начальное состояние и обязательные поля')}
      <div class="choice-list">
        <button class="choice ${ct.type === 'task' ? 'selected' : ''}" data-do="chooseType" data-id="task"><span class="radio"></span><span><b>Обычная задача</b><small>Передаётся в работу сразу после создания и назначения ответственного.</small></span></button>
        <button class="choice ${ct.type === 'blocked' ? 'selected' : ''}" data-do="chooseType" data-id="blocked"><span class="radio"></span><span><b>Заблокированная задача</b><small>Создаётся с препятствием и причиной, чтобы контекст не потерялся.</small></span></button>
      </div>
      <div class="btn-row"><button class="btn" data-do="cancelCreate">← Назад</button><button class="btn primary" data-do="createNext">Продолжить</button></div>
    </section>`;
  } else if (ct.step === 1) {
    body = `<section class="card white">
      ${cardHead(ct.type === 'blocked' ? 'Описание и препятствие' : 'Описание задачи', 'tasks')}
      <div class="field"><label for="taskName">Название</label><input class="input" id="taskName" value="${esc(ct.name)}" placeholder="Коротко сформулируйте задачу"><div class="inline-error" id="err-taskName">${esc(ui.errors.name || '')}</div></div>
      <div class="field"><label for="taskDesc">Описание</label><textarea class="input" id="taskDesc" placeholder="Контекст и ожидаемый результат">${esc(ct.desc)}</textarea></div>
      <div class="inline-fields">
        <div class="field"><label for="taskAssignee">Ответственный</label><select class="input" id="taskAssignee">${['Оркестратор', 'Владелец', 'Проверяющий', 'Исполнитель'].map((a) => `<option ${ct.assignee === a ? 'selected' : ''}>${a}</option>`).join('')}</select></div>
        ${ct.type === 'blocked' ? `<div class="field"><label for="taskReason">Причина блокировки</label><input class="input" id="taskReason" value="${esc(ct.reason)}" placeholder="Что мешает начать работу"><div class="inline-error" id="err-taskReason">${esc(ui.errors.reason || '')}</div></div>` : ''}
      </div>
      <div class="btn-row"><button class="btn" data-do="createBack">← Назад</button><button class="btn primary" data-do="createNext">Проверить</button></div>
    </section>`;
  } else if (ct.step === 2) {
    body = `<section class="card white">
      ${cardHead('Проверьте перед созданием', 'check')}
      <h3 id="create-preview-title" tabindex="-1" class="small muted" style="margin:0 0 10px;font-weight:500">Задача получит ID и откроется после подтверждения.</h3>
      ${kv([
        ['Тип', ct.type === 'blocked' ? 'Заблокированная задача' : 'Обычная задача'],
        ['Название', esc(ct.name)],
        ['Описание', esc(ct.desc || '—')],
        ['Ответственный', esc(ct.assignee)],
        ['Начальный статус', pill(ct.type === 'blocked' ? 'Блокировка' : 'В работе')],
        ...(ct.type === 'blocked' ? [['Причина', esc(ct.reason)]] : []),
      ])}
      <div class="btn-row"><button class="btn" data-do="createBack">← Назад</button><button class="btn primary" data-do="createConfirm">Создать задачу</button></div>
    </section>`;
  } else {
    const created = taskById(ui.createdTask);
    body = `<section class="card white">
      <div class="receipt" style="margin-top:0">
        <div class="receipt-head"><span class="receipt-icon">${icon('check')}</span><span id="created-title" tabindex="-1">Задача создана</span></div>
        ${created ? kv([
          ['ID', esc(created.id)],
          ['Название', esc(created.name)],
          ['Статус', pill(created.status)],
          ['Ответственный', esc(created.assignee)],
          ...(created.reason ? [['Причина', esc(created.reason)]] : []),
        ]) : ''}
        ${created && created.reason ? '<p class="small muted">Причина зафиксирована и видна в карточке задачи.</p>' : ''}
        <div class="btn-row">
          <button class="btn primary" data-do="openCreated">Открыть задачу ${icon('arrow')}</button>
          <button class="btn" data-do="nav" data-id="Задачи">К списку задач</button>
        </div>
      </div>
    </section>`;
  }
  return backButton('Отмена', 'cancelCreate') + pageHead({ eyebrow: 'Работа · Создание', title: 'Новая задача', lead: 'Тип, описание и проверка перед сохранением.' }) + createStepper(ct.step) + body;
}

/* ---------- history & message ---------- */
function renderHistory() {
  const m = meta();
  const rows = m.messageOrder.map((id) => {
    const msg = m.messages[id];
    return `<tr>
      <td><button class="list-title" data-do="openMsg" data-id="${esc(id)}" ${msg.available ? '' : 'disabled'}>${esc(msg.title)}</button>
        <div class="list-meta">${esc(msg.locator)}</div></td>
      <td class="hide-sm">${esc(msg.agent)}</td>
      <td class="hide-sm muted">${esc(msg.date)}</td>
      <td class="small mono">#${esc(id)}</td>
      <td>${msg.available ? `<button class="btn small" data-do="openMsg" data-id="${esc(id)}">Открыть</button>` : pill('Источник недоступен', 'danger')}</td>
    </tr>`;
  }).join('');
  return pageHead({
    eyebrow: 'Работа',
    title: 'История',
    lead: 'Результаты сессий с проектом, агентом, сессией, временем и точным сообщением.',
  }) + `<section class="card white">
    <div class="table-wrap"><table class="tbl">
      <thead><tr><th>Сессия и локатор</th><th class="hide-sm">Агент</th><th class="hide-sm">Время</th><th>Сообщение</th><th>Действие</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </section>
  <p class="notice">Недоступный источник помечен. Возврат из сообщения восстанавливает выборку и позицию.</p>`;
}

function renderMessage(id) {
  const m = meta();
  const msg = m.messages[id];
  if (!msg) return pageHead({ eyebrow: 'История', title: 'Сообщение не найдено', lead: 'Выберите сообщение из истории.' }) + `<button class="btn" data-do="backFromMessage">К истории</button>`;
  const related = m.messageOrder.includes(id) ? taskBySource(id) : null;
  return backButton(msgBack === 'Задача' ? 'К задаче' : 'К истории', 'backFromMessage') + pageHead({
    eyebrow: `История · сообщение ${id}`,
    title: msg.title,
    lead: msg.available ? 'Точное сообщение источника с проектом, агентом и сессией.' : 'Источник помечен как недоступный.',
  }) + `<section class="card white">
    ${cardHead(msg.title, 'history', msg.available ? pill('Доступен', 'ok') : pill('Источник недоступен', 'danger'))}
    ${kv([
      ['Проект', esc(m.label)],
      ['Агент', esc(msg.agent)],
      ['Сессия', `<span class="mono">${esc(msg.session)}</span>`],
      ['Время', esc(msg.date)],
      ['Локатор', `<span class="mono">${esc(msg.locator)}</span>`],
      ['Сообщение', `<span class="mono">#${esc(id)}</span>`],
    ])}
    ${msg.available
      ? `<div style="margin-top:14px"><blockquote class="quote">${esc(msg.text)}</blockquote></div>
         ${msg.taskId ? `<div class="btn-row"><button class="btn" data-do="openTask" data-id="${esc(msg.taskId)}">Открыть задачу ${esc(msg.taskId)} ${icon('arrow')}</button></div>` : ''}`
      : `<div class="callout danger" style="margin-bottom:0"><b>Источник недоступен</b><p>Точный контекст сообщения нельзя открыть по сохранённому локатору. Ссылка и метаданные сохранены.</p></div>`}
  </section>`;
}

/* ---------- memory ---------- */
function renderMemory() {
  const st = pstate();
  const pr = meta().proposed;
  let proposedHtml = '';
  if (st.decision === null) {
    proposedHtml = `<section class="card white">
      ${cardHead('Предложения', 'memory', pill('Предложено'), 'Обсуждение становится основанием памяти только через явное решение')}
      <div class="list-row" style="border-top:0;padding-top:0">
        <span class="status-dot warn"></span>
        <div class="list-main"><div class="list-title">${esc(pr.title)}</div>
          <div class="list-meta">Область: Проект ${esc(meta().label)} · Тип: ${esc(pr.type)} · Ревизия ${esc(pr.rev)}</div></div>
        ${pill('Предложено')}
      </div>
      <blockquote class="quote" style="margin-top:12px">${esc(pr.text)}</blockquote>
      <div class="btn-row">
        <button class="btn subtle small" data-do="openMsg" data-id="${esc(pr.messageId)}">${icon('doc')} Проверить источник · сообщение ${esc(pr.messageId)}</button>
      </div>
      <div class="btn-row">
        <button class="btn primary" data-do="memoryAccept">Принять в память проекта</button>
        <button class="btn" data-do="memoryReject">Отклонить</button>
      </div>
    </section>`;
  } else {
    const accepted = st.decision === 'accepted';
    proposedHtml = `<section class="card white">
      ${cardHead('Рассмотренные', 'memory', pill(accepted ? 'Принято' : 'Отклонено', accepted ? 'ok' : 'danger'))}
      <div class="list-row" style="border-top:0;padding-top:0">
        <span class="status-dot ${accepted ? '' : 'danger'}"></span>
        <div class="list-main"><div class="list-title">${esc(pr.title)}</div>
        <div class="list-meta">Предыдущий выбор оператора · решение зафиксировано · ревизия ${accepted ? 'r4' : esc(pr.rev)}</div></div>
        ${pill(accepted ? 'Принято' : 'Отклонено', accepted ? 'ok' : 'danger')}
      </div>
      <p class="small muted" style="margin-top:10px">${accepted ? 'Запись перенесена в действующие записи проекта.' : 'Отклонённое предложение не попадает в действующие записи.'}</p>
    </section>`;
  }

  const records = memoryRecords().map((r) => `<div class="list-row">
    <span class="status-dot neutral"></span>
    <div class="list-main"><div class="list-title">${esc(r.title)}</div>
      <div class="list-meta">${esc(r.scope)} · ${esc(r.type)} · ревизия ${esc(r.rev)} · ${esc(r.source)}</div></div>
    ${r.scope === 'Глобальная' ? '<span class="tag">Глобальная</span>' : ''}
  </div>`).join('');

  const rd = ui.recordDraft;
  const recordForm = ui.recordOpen ? `<section class="card white">
    ${cardHead('Новая запись', 'plus')}
    <div class="field"><label for="recTitle">Название</label><input class="input" id="recTitle" value="${esc(rd.title)}" placeholder="Короткая формулировка"></div>
    <div class="inline-fields">
      <div class="field"><label for="recType">Тип</label><select class="input" id="recType">${Object.entries(MEMORY_TYPES).map(([k, v]) => `<option value="${k}" ${rd.type === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      <div class="field"><label for="recScope">Область</label><select class="input" id="recScope">
        <option value="project" ${rd.scope === 'project' ? 'selected' : ''}>Проект ${esc(meta().label)}</option>
        <option value="global" ${rd.scope === 'global' ? 'selected' : ''}>Глобальная область</option>
      </select></div>
    </div>
    ${rd.scope === 'global' ? `<label class="check"><input type="checkbox" id="recAck" ${rd.ack ? 'checked' : ''}><span>Подтверждаю запись в глобальную область</span></label><div class="field-hint">Глобальная запись видна во всех проектах и требует явного выбора области.</div>` : ''}
    <div class="field" style="margin-top:12px"><label for="recText">Текст записи</label><textarea class="input" id="recText" placeholder="Что сохранить в память?">${esc(rd.text)}</textarea></div>
    ${ui.recordError ? `<div class="inline-error">${esc(ui.recordError)}</div>` : ''}
    <div class="btn-row"><button class="btn primary" data-do="recordSave">Сохранить запись</button><button class="btn" data-do="recordCancel">Отмена</button></div>
  </section>` : '';

  return pageHead({
    eyebrow: 'Знания',
    title: 'Память',
    lead: 'Предложения и действующие записи раздельно: область, тип, источник и ревизия.',
    actions: `<button class="btn" data-do="toggleRecord">${icon('plus')} Новая запись</button>`,
  }) + proposedHtml + `
  ${recordForm}
  <section class="card" style="margin-top:16px">
    ${cardHead('Действующие записи', 'memory', `<span class="small faint">${memoryRecords().length} записей</span>`, '')}
    ${records || '<p class="muted">Действующих записей нет.</p>'}
  </section>
  <p class="notice">Закрытые записи не отображаются в списках, счётчиках и поиске.</p>`;
}

/* ---------- skills ---------- */
function renderSkills() {
  const rows = SKILLS.map((s) => `<div class="list-row">
    <span class="status-dot ${s.status === 'Активен' ? '' : 'warn'}"></span>
    <div class="list-main"><button class="list-title" data-do="openSkill" data-id="${esc(s.id)}">${esc(s.name)}</button>
      <div class="list-meta">${esc(s.scope)} · ${esc(s.summary)}</div></div>
    ${pill(s.status)}
    <button class="btn small" data-do="openSkill" data-id="${esc(s.id)}">Открыть</button>
  </div>`).join('');
  return pageHead({
    eyebrow: 'Знания',
    title: 'Навыки',
    lead: 'Каталог, область, статус и доступность в данном проекте.',
  }) + `<section class="card white">${cardHead('Каталог навыков', 'skills', '', '')}${rows}</section>
  <p class="notice">Публикация навыков управляется человеком. ${isBB ? 'Адаптер BB передаёт переход статуса только при соответствующем праве.' : 'В автономной поставке управление публикацией выполняется человеком вне интерфейса.'}</p>`;
}

function renderSkillDetail(id) {
  const s = SKILLS.find((x) => x.id === id);
  if (!s) return pageHead({ eyebrow: 'Навыки', title: 'Навык не найден', lead: 'Выберите навык из каталога.' }) + `<button class="btn" data-do="skillBack">К навыкам</button>`;
  const draft = s.status === 'Черновик';
  return backButton('К навыкам', 'skillBack') + pageHead({
    eyebrow: 'Навыки · ' + s.scope,
    title: s.name,
    lead: s.summary,
  }) + `<section class="card white">
    ${cardHead(s.name, 'skills', pill(s.status))}
    ${kv([
      ['Область', esc(s.scope)],
      ['Статус', pill(s.status)],
      ['Доступность', draft ? `Черновик виден только в проекте ${esc(meta().label)}` : `Доступен в проекте ${esc(meta().label)}`],
      ['Владелец решения', draft ? 'Человек — продвижение черновика' : '—'],
      ['Источник определения', 'AKS · skills/catalog.json'],
    ])}
    <div style="margin-top:14px"><blockquote class="quote">${esc(s.body)}</blockquote></div>
    ${draft
      ? `<div class="callout info" style="margin-bottom:0"><b>Черновик не активен</b><p>Продвижение черновика — решение человека. ${isBB ? 'Адаптер BB поддерживает project_skill_transition при праве управления.' : 'В автономном AKS публикация выполняется человеком через CLI.'}</p></div>`
      : `<div class="callout success" style="margin-bottom:0"><b>Навык доступен</b><p>Текст навыка доступен в этом проекте.</p></div>`}
  </section>`;
}

/* ---------- strategy ---------- */
function renderStrategy() {
  const pr = meta().proposed;
  const astraHtml = isBB
    ? `<section class="card" style="margin-top:16px">
        ${cardHead('Вызов Astra', 'spark', '', 'Редкий сценарий BB: старт проекта или пересмотр этапа')}
        <p class="small muted" style="margin-top:0">Astra вызывается явно. Перед вызовом покажите причину и единственный редактируемый артефакт — STRATEGY.md.</p>
        ${ui.astra === 0 ? `<div class="btn-row"><button class="btn primary" data-do="astraStart">Вызвать Astra</button></div>`
          : ui.astra === 1 ? `<div class="callout info" style="margin-bottom:0"><b id="astra-title" tabindex="-1">Причина вызова</b><p>Пересмотр этапа 1. Единственный редактируемый артефакт — STRATEGY.md. Код, конфигурации и миграции не изменяются.</p><div class="btn-row"><button class="btn" data-do="astraCancel">Отмена</button><button class="btn primary" data-do="astraConfirm">Подтвердить вызов</button></div></div>`
          : `<div class="callout success" style="margin-bottom:0"><b>Вызов Astra передан в BB</b><p>Изменения появятся в STRATEGY.md после подтверждения Стратега.</p><div class="btn-row"><button class="btn subtle small" data-do="astraCancel">Сбросить</button></div></div>`}
      </section>`
    : `<p class="notice">Изменение стратегии через Astra — отдельный сценарий BB; в автономной поставке доступно только чтение.</p>`;

  return pageHead({
    eyebrow: 'Знания',
    title: 'Стратегия',
    lead: 'STRATEGY.md, текущий этап и связанное основание.',
  }) + `<section class="card white">
    ${cardHead('STRATEGY.md', 'strategy', pill('Действует', 'ok'))}
    ${kv([
      ['Статус', 'Утверждено Стратегом (Astra)'],
      ['Этап', 'Этап 1 · Восстановление контекста'],
      ['Критерий выхода', 'Следующий участник видит основание и сохранённое решение.'],
      ['Связанный план', 'План первого релиза'],
      ['Связанное решение', `<button class="link-btn" data-do="openMsg" data-id="${esc(pr.messageId)}">«${esc(pr.title)}» · сообщение ${esc(pr.messageId)}</button>`],
    ])}
    <div style="margin-top:14px"><blockquote class="quote">Передать задачу с проверяемым следующим шагом. Не менять схему БД без миграций и не дублировать логику.</blockquote></div>
  </section>` + astraHtml;
}

/* ---------- modules ---------- */
function renderModules() {
  const st = pstate();
  const mp = ui.modulePreview;
  const graphOn = !st.graphOff;
  const modules = [
    { name: 'Ядро задач', layer: 'global', on: true, desc: 'Задачи, статусы и журнал.' },
    { name: 'Память', layer: 'global', on: true, desc: 'Записи, предложения и ревизии.' },
    { name: 'История', layer: 'global', on: true, desc: 'Сессии и точные сообщения.' },
    { name: 'Граф знаний', layer: 'project', on: graphOn, desc: 'Связи между памятью, навыками и задачами. Зависимость: ссылки навыков.', toggle: true },
    { name: 'Интеграции', layer: 'project', on: true, desc: 'Привязка и очередь передачи.' },
  ];
  const rows = modules.map((m) => `<div class="list-row">
    <span class="status-dot ${m.on ? '' : 'neutral'}"></span>
    <div class="list-main"><div class="list-title">${esc(m.name)}</div>
      <div class="list-meta">${esc(m.desc)} · слой ${esc(m.layer)}</div></div>
    ${pill(m.on ? 'Включён' : 'Выключен', m.on ? 'ok' : '')}
    ${m.toggle ? `<button class="btn small" data-do="moduleToggle">Изменить состояние</button>` : '<span class="tag">Всегда включён</span>'}
  </div>`).join('');

  let previewHtml = '';
  if (mp) {
    if (mp.stale) {
      previewHtml = `<section class="card white" style="margin-top:16px">
        ${cardHead('Предпросмотр устарел', 'warn')}
        <div class="callout warn" style="margin-bottom:0">
          <b id="preview-title" tabindex="-1">Настройки изменились после предпросмотра</b>
          <p>Другой оператор изменил профиль проекта на «${esc(st.profile)}». Фактическое состояние графа: ${graphOn ? 'включён' : 'выключен'}. Ваше намерение сохранено — запросите новый предпросмотр.</p>
          <div class="btn-row"><button class="btn" data-do="moduleCancel">Отмена</button><button class="btn primary" data-do="moduleRePreview">Запросить новый предпросмотр</button></div>
        </div>
      </section>`;
    } else {
      const afterOn = !mp.targetGraphOff;
      previewHtml = `<section class="card white" style="margin-top:16px">
        ${cardHead('Предпросмотр изменения', 'modules')}
        <h3 id="preview-title" tabindex="-1" class="small muted" style="margin:0 0 10px;font-weight:500">Проверьте зависимые модули и побочные эффекты.</h3>
        ${kv([
          ['Область', `Проект ${esc(meta().label)}`],
          ['Профиль', esc(st.profile)],
          ['Модуль', 'Граф знаний'],
          ['Было', pill(graphOn ? 'Включён' : 'Выключен', graphOn ? 'ok' : '')],
          ['Станет', pill(afterOn ? 'Включён' : 'Выключен', afterOn ? 'ok' : '')],
          ['Зависимые модули', 'Навыки · ссылки на граф'],
          ['Побочные эффекты', afterOn ? 'Ссылки навыков на граф восстановятся в этом проекте. Записи памяти сохранятся.' : 'Ссылки навыков на граф станут недоступны в этом проекте. Записи памяти сохранятся.'],
        ])}
        <div class="btn-row">
          <button class="btn" data-do="moduleCancel">Отмена</button>
          <button class="btn primary" data-do="moduleApply">Применить</button>
        </div>
        <div class="btn-row"><button class="link-btn" data-do="moduleExternal">Смоделировать изменение другим оператором</button></div>
      </section>`;
    }
  }

  return pageHead({
    eyebrow: 'Управление',
    title: 'Модули',
    lead: 'Профиль, эффективное состояние и зависимость модулей.',
  }) + `<section class="card white">
    ${cardHead('Профиль проекта', 'modules')}
    ${kv([
      ['Область', `Проект ${esc(meta().label)} (явная)`],
      ['Профиль', esc(st.profile)],
      ['Глобальные модули', 'Задаются на уровне установки'],
    ])}
    <p class="small muted" style="margin-top:10px">Изменение модуля проходит через предпросмотр: выбор → проверка зависимостей → применить или отменить → перечитать.</p>
  </section>
  <section class="card white" style="margin-top:16px">
    ${cardHead('Модули проекта', 'modules', '', '')}
    ${rows}
  </section>
  ${previewHtml}`;
}

/* ---------- integrations ---------- */
function renderIntegrations() {
  const blocked = allTasks().find((t) => t.status === 'Блокировка') || allTasks()[0];
  return pageHead({
    eyebrow: 'Управление',
    title: 'Интеграции',
    lead: 'Привязка, последнее обновление, очередь, попытки и конфликт по полю.',
  }) + `<section class="card white">
    ${cardHead('GitHub', 'integrations', pill('Привязано', 'ok'))}
    ${kv([
      ['Привязка', 'GitHub · tikhomirov/aks'],
      ['Область', `Проект ${esc(meta().label)}`],
      ['Последнее обновление', 'Сегодня, 09:40'],
      ['Очередь', '1 операция'],
      ['Попытки', '2'],
      ['Режим', 'Просмотр · MVP'],
    ])}
  </section>
  <section class="card white" style="margin-top:16px">
    ${cardHead('Очередь передачи', 'clock')}
    <div class="list-row">
      <span class="status-dot info"></span>
      <div class="list-main"><div class="list-title">${esc(blocked.id)} · обновление задачи</div>
        <div class="list-meta">Ожидает отправки · попытка 2</div></div>
      ${pill('Ожидает отправки')}
      <button class="btn small" data-do="openTask" data-id="${esc(blocked.id)}">Открыть задачу</button>
    </div>
    <div class="list-row">
      <span class="status-dot danger"></span>
      <div class="list-main"><div class="list-title">Расхождение поля «Статус»</div>
        <div class="list-meta">Локально: Блокировка · Трекер: В работе</div></div>
      ${pill('Конфликт')}
    </div>
    <div class="btn-row">
      <button class="btn" disabled>Синхронизировать</button>
      <button class="btn" disabled>Разрешить конфликт</button>
    </div>
    <p class="disabled-note">${isBB ? 'Требуется адаптер BB и право управления. В демонстрации операции недоступны.' : 'В автономной поставке общая операция — просмотр. Ручная синхронизация и разрешение конфликта требуют адаптера BB и прав.'}</p>
  </section>`;
}

/* ---------- agents (BB only) ---------- */
function renderAgents() {
  const a = ui.agent;
  const perm = ui.agentPerm;
  const avail = perm === 'operator';
  const permSelect = `<label class="field-inline">Условия BB
    <select class="select" id="agentPerm" aria-label="Условия BB">
      ${[['operator', 'Оператор · полные права'], ['readonly', 'Только чтение'], ['offline', 'Хост недоступен'], ['adapter', 'Версия без запуска'], ['module', 'Модуль выключен']].map(([v, l]) => `<option value="${v}" ${perm === v ? 'selected' : ''}>${l}</option>`).join('')}
    </select></label>`;
  const permMessage = {
    readonly: 'Доступен просмотр. Запуск и ответы требуют права управления.',
    offline: 'Связь с хостом потеряна. Состояние исполнения неизвестно. Последнее успешное чтение: 09:42.',
    adapter: 'Установленный адаптер BB не поддерживает запуск. Обновите версию адаптера.',
    module: 'Модуль «Агенты» выключен для этого проекта.',
  }[perm];
  const focusTask = allTasks().find((t) => t.id === 'ATL-44') || allTasks()[1] || allTasks()[0];
  const role = AGENT_ROLES[a.role] || AGENT_ROLES.worker;
  const activeStep = a.step;

  let flow = '';
  if (!avail) {
    flow = `<div class="callout warn" style="margin-bottom:0"><b>Запуск недоступен</b><p>${esc(permMessage)}</p><p style="margin-bottom:0">Хост повторно проверяет полномочия при подтверждении.</p></div>
      <div class="btn-row"><button class="btn primary" disabled>Проверить назначение</button></div>`;
  } else if (a.step === 0) {
    flow = `<div class="field"><label for="agentRole">Роль исполнителя</label><select class="input" id="agentRole">${Object.entries(AGENT_ROLES).map(([k, r]) => `<option value="${k}" ${a.role === k ? 'selected' : ''}>${r.label} · ${r.cast}</option>`).join('')}</select></div>
      <div class="field"><label for="agentGoal">Цель задания</label><textarea class="input" id="agentGoal">${esc(a.goal)}</textarea>${ui.errors.agentGoal ? `<div class="inline-error">${esc(ui.errors.agentGoal)}</div>` : ''}</div>
      ${kv([
        ['Задача', focusTask ? `${esc(focusTask.id)} · ${esc(focusTask.name)}` : '—'],
        ['Хост', 'workstation · хост проекта'],
        ['Параметры исполнения', 'Провайдер: доступный на хосте · Модель: по умолчанию'],
      ])}
      <p class="small muted" style="margin-top:10px">Роли, касты и границы приходят из AKS. Запуск, выбор провайдера и модели выполняет BB.</p>
      <div class="btn-row"><button class="btn primary" data-do="agentNext">Проверить назначение</button></div>`;
  } else if (a.step === 1) {
    flow = `<h3 id="preview-title" tabindex="-1" class="small muted" style="margin:0 0 10px;font-weight:500">Проверьте назначение и последствия перед запуском.</h3>
      ${kv([
        ['Задача', focusTask ? `${esc(focusTask.id)} · ${esc(focusTask.name)}` : '—'],
        ['Роль', `${esc(role.label)} · каста ${esc(role.cast)} · источник AKS`],
        ['Границы роли', esc(role.limits)],
        ['Хост', 'workstation · хост проекта'],
        ['Параметры', 'Провайдер: доступный на хосте · Модель: по умолчанию'],
        ['attemptId', `<span class="mono">${esc(a.attempt)}</span>`],
        ['Последствия', 'Будет создан дочерний тред. До подтверждения назначения тред может существовать в ожидании; одна попытка создаёт максимум один тред.'],
      ])}
      <div class="btn-row"><button class="btn" data-do="agentBack">← Назад</button><button class="btn primary" data-do="agentConfirm">Подтвердить запуск</button></div>`;
  } else if (a.step === 2) {
    if (a.offline) {
      flow = `<div class="callout warn" style="margin-bottom:0"><b id="offline-title" tabindex="-1">Связь потеряна</b><p>Хост: workstation · последнее успешное чтение: 09:42. Изменение недоступно. Попытка <span class="mono">${esc(a.attempt)}</span> сохранена.</p><div class="btn-row"><button class="btn primary" data-do="agentReconnect">Перечитать попытку ${esc(a.attempt)}</button></div></div>`;
    } else {
      flow = `<div class="callout info" style="margin-bottom:0">
          <span class="pill info">Подтверждение действия</span>
          <b>Исполнитель запросил подтверждение</b>
          <p>Обновить статус задачи ${focusTask ? esc(focusTask.id) : 'ATL-44'} на «На проверке».</p>
          ${kv([
            ['Тип запроса', 'Подтверждение действия'],
            ['Область', `Задача ${focusTask ? esc(focusTask.id) : 'ATL-44'}`],
            ['Тред', `<span class="mono">thr_worker_7f3a21</span>`],
            ['Хост', 'workstation'],
            ['attemptId', `<span class="mono">${esc(a.attempt)}</span>`],
          ])}
          <div class="btn-row">
            <button class="btn" data-do="agentReject">Отклонить</button>
            <button class="btn primary" data-do="agentApprove">Одобрить действие</button>
          </div>
          <div class="btn-row"><button class="link-btn" data-do="agentOffline">Смоделировать обрыв связи</button></div>
        </div>`;
    }
  } else {
    const ok = a.interaction === 'approved';
    flow = `${kv([
        ['Запрос участия', ok ? pill('Одобрен', 'ok') : pill('Отклонён', 'danger')],
        ['Ответ передан', ok ? `Да · ${pill('Ответ отправлен', 'ok')}` : `Нет · ${pill('Отказ передан исполнителю', 'danger')}`],
        ['Тред', ok ? pill('Активен', 'info') : pill('Завершён')],
        ['Заключение проверяющего', a.outputRead ? pill('Принято', 'ok') : pill('Ожидается')],
        ['Задача', `${focusTask ? esc(focusTask.id) : 'ATL-44'} · ${ok ? (a.outputRead ? 'результат получен' : 'на проверке') : 'без изменений'}`],
        ['attemptId', `<span class="mono">${esc(a.attempt)}</span>`],
      ])}
      ${ok
        ? (a.outputRead
          ? `<div class="callout success"><b>Результат получен</b><p>Проверка завершена: замечаний нет. Результат возвращается в задачу для независимой проверки.</p>
              ${a.returned ? `<p style="margin-bottom:0">${pill('Результат возвращён', 'ok')} Задача переведена на независимую проверку; закрытие — отдельное действие.</p>` : ''}</div>
             ${a.returned ? '' : '<div class="btn-row"><button class="btn primary" data-do="agentReturn">Вернуть результат в задачу</button></div>'}`
          : `<div class="btn-row" style="margin-top:12px"><button class="btn primary" data-do="agentOutput">Прочитать результат (output)</button></div>`)
        : `<div class="callout warn" style="margin-bottom:0"><b>Запрос отклонён</b><p>Причина доступна в треде. Новый запуск — отдельное осознанное действие.</p><div class="btn-row"><button class="btn" data-do="agentReset">Начать новую передачу</button></div></div>`}`;
  }

  const roleCards = [
    ['elite', 'Astra', 'Стратегия проекта', 'Вызывается явно при старте проекта или пересмотре этапа. Единственный редактируемый артефакт — STRATEGY.md.'],
    ['management', 'Оркестратор', 'Диалог по умолчанию', 'Определяет цель, делегирует, сопоставляет результаты и оформляет передачу. Планировщик и Архитектор работают в пределах своих ролей.'],
    ['workers', 'Исполнитель · Проверяющий', 'Ограниченное задание', 'Повторный цикл связывает новую попытку с причиной доработки. Независимый проверяющий возвращает заключение в задачу.'],
    ['workers · rev 7', 'Пользовательская роль «Ревьюер»', 'Проверка результата', 'Допустимые действия: открыть задачу, передать заключение. Источник определения — AKS assistants resolver.'],
  ].map(([cast, name, duty, text]) => `<div class="list-row">
    <span class="status-dot neutral"></span>
    <div class="list-main">
      <div class="list-title">${esc(name)} <span class="tag">${esc(cast)}</span></div>
      <div class="list-meta">${esc(duty)} · ${esc(text)}</div>
    </div>
  </div>`).join('');

  return pageHead({
    eyebrow: 'Управление',
    title: 'Агенты',
    lead: 'Роли AKS, передача работы исполнителю и ответы на запросы участия.',
    actions: permSelect,
  }) + `<section class="card white">
    ${cardHead('Передача исполнителю', 'agents', sizeTag(a.step))}
    <div class="stepper" aria-label="Этапы передачи">${['Подготовка', 'Проверка назначения', 'Запрос участия', 'Результат'].map((l, i) => {
      const cls = i < activeStep ? 'done' : i === activeStep ? 'current' : '';
      return `<div class="step ${cls}" ${i === activeStep ? 'aria-current="step"' : ''}><span>${l}</span></div>`;
    }).join('')}</div>
    <div style="margin-top:14px">${flow}</div>
  </section>
  <section class="card white" style="margin-top:16px">
    ${cardHead('Роли проекта', 'shield', '', 'Эффективный контракт AKS · источник определения и допустимые действия')}
    ${roleCards}
    <p class="notice">Роль без назначенной касты требует разбора движком: запуск исключён до валидного ответа. Исходная роль и привязки сохраняются.</p>
  </section>
  <p class="notice">Хост, версия адаптера, режим и права BB определяют доступность исполнения. Запросы участия и результаты отображаются отдельно.</p>`;
}
function sizeTag(step) {
  return `<span class="tag">${['Подготовка', 'Проверка', 'Запрос участия', 'Результат'][step] || ''}</span>`;
}

/* ---------- dispatcher ---------- */
function pageHtml() {
  switch (page) {
    case 'Обзор': return renderOverview();
    case 'Задачи': return renderTasks();
    case 'Задача': return renderTask(activeTask);
    case 'Новая задача': return renderNewTask();
    case 'История': return renderHistory();
    case 'Сообщение': return renderMessage(activeMessage);
    case 'Память': return renderMemory();
    case 'Навыки': return renderSkills();
    case 'Навык': return renderSkillDetail(activeSkill);
    case 'Стратегия': return renderStrategy();
    case 'Модули': return renderModules();
    case 'Интеграции': return renderIntegrations();
    case 'Агенты': return isBB ? renderAgents() : renderOverview();
    default: return renderOverview();
  }
}

function render() {
  renderSidebar();
  const crumb = activeNav();
  const crumbs = by('crumbs');
  if (crumbs) crumbs.innerHTML = `Рабочее пространство <span aria-hidden="true">/</span> <b>${esc(crumb)}</b>`;
  const content = by('content');
  content.innerHTML = `<div id="feedback" class="feedback ${ui.feedbackError ? 'error' : ''}" role="status" aria-live="polite">${ui.feedback ? esc(ui.feedback) : ''}</div>` + pageHtml();
}

function go(name, opts = {}) {
  page = name;
  ui.feedback = '';
  ui.feedbackError = false;
  ui.errors = {};
  const sidebar = by('sidebar');
  sidebar.classList.remove('open');
  render();
  if (opts.restoreScroll) window.scrollTo(0, opts.scroll || 0);
  else window.scrollTo(0, 0);
  const title = by('page-title') || by('receipt-title') || by('preview-title');
  if (title) title.focus({ preventScroll: true });
}

function focusAfter(selector) {
  render();
  const el = document.querySelector(selector);
  if (el) el.focus({ preventScroll: true });
}

/* ---------- interactions ---------- */
function openTask(id) {
  previous = page === 'Задача' ? previous : page;
  if (page === 'Новая задача') previous = 'Задачи';
  activeTask = id;
  taskBackScroll = window.scrollY;
  const t = taskById(id);
  ui.draftNote = '';
  ui.draftAssignee = t ? t.assignee : 'Владелец';
  ui.taskPreview = null;
  ui.receipt = null;
  ui.completion = null;
  ui.feedback = '';
  go('Задача');
}

function readCreateFields() {
  const ct = ui.createTask;
  if (by('taskName')) ct.name = by('taskName').value.trim();
  if (by('taskDesc')) ct.desc = by('taskDesc').value.trim();
  if (by('taskAssignee')) ct.assignee = by('taskAssignee').value;
  if (by('taskReason')) ct.reason = by('taskReason').value.trim();
}

function readRecordFields() {
  const d = ui.recordDraft;
  if (by('recTitle')) d.title = by('recTitle').value.trim();
  if (by('recText')) d.text = by('recText').value.trim();
  if (by('recType')) d.type = by('recType').value;
  if (by('recScope')) d.scope = by('recScope').value;
  if (by('recAck')) d.ack = by('recAck').checked;
}

document.addEventListener('click', (e) => {
  const menu = e.target.closest('#menu-btn');
  if (menu) {
    const sidebar = by('sidebar');
    const open = sidebar.classList.toggle('open');
    menu.setAttribute('aria-expanded', String(open));
    return;
  }
  const el = e.target.closest('[data-do]');
  if (!el || el.disabled) return;
  const act = el.dataset.do;
  const id = el.dataset.id;

  switch (act) {
    case 'nav':
      if (id === 'Агенты' && !isBB) return;
      activeSkill = null;
      ui.feedback = '';
      go(id);
      break;
    case 'setFilter':
      filter = id === 'Все' ? '' : id;
      render();
      break;
    case 'metricFilter':
      filter = id === 'all' ? '' : id;
      previous = 'Обзор';
      go('Задачи');
      break;
    case 'openTask':
      openTask(id);
      break;
    case 'back':
      activeTask = null;
      go(previous || 'Задачи', { restoreScroll: true, scroll: taskBackScroll });
      break;
    case 'newTask':
      startNewTask();
      break;
    case 'cancelCreate':
      ui.createTask = null;
      go(createOrigin || 'Задачи');
      break;
    case 'chooseType':
      ui.createTask.type = id;
      render();
      break;
    case 'createNext': {
      const ct = ui.createTask;
      if (ct.step === 0) {
        ct.step = 1;
        ui.errors = {};
        focusAfter('#taskName');
      } else if (ct.step === 1) {
        readCreateFields();
        ui.errors = {};
        if (!ct.name) ui.errors.name = 'Введите название задачи.';
        if (ct.type === 'blocked' && !ct.reason) ui.errors.reason = 'Укажите причину блокировки.';
        if (Object.keys(ui.errors).length) { focusAfter(ui.errors.name ? '#taskName' : '#taskReason'); return; }
        ct.step = 2;
        focusAfter('#create-preview-title');
      }
      break;
    }
    case 'createBack':
      if (ui.createTask.step === 2) { ui.createTask.step = 1; render(); }
      else if (ui.createTask.step === 1) { ui.createTask.step = 0; render(); }
      break;
    case 'createConfirm': {
      const st = pstate();
      const ct = ui.createTask;
      const num = 50 + st.extraTasks.length;
      const newId = `${meta().code}-${num}`;
      const blocked = ct.type === 'blocked';
      const newTask = {
        id: newId, name: ct.name, status: blocked ? 'Блокировка' : 'В работе', assignee: ct.assignee,
        updated: 'только что', desc: ct.desc, reason: blocked ? ct.reason : '', sourceMsg: null,
        evidence: blocked ? ['step', 'review', 'report'] : ['step', 'review', 'report'],
        stepDone: false, reviewDone: false, reportDone: false, customEvidence: [], created: true,
      };
      st.extraTasks.push(newTask);
      persist();
      ui.createdTask = newId;
      ct.step = 3;
      focusAfter('#created-title');
      break;
    }
    case 'openCreated':
      ui.createTask = null;
      openTask(ui.createdTask);
      break;
    case 'openMsg':
      msgBack = page;
      msgBackScroll = window.scrollY;
      activeMessage = id;
      go('Сообщение');
      break;
    case 'backFromMessage':
      go(msgBack === 'Задача' ? 'Задача' : 'История', { restoreScroll: true, scroll: msgBackScroll });
      break;
    case 'previewNote': {
      const note = by('note') ? by('note').value.trim() : '';
      const assignee = by('assigneeSelect') ? by('assigneeSelect').value : ui.draftAssignee;
      ui.draftNote = by('note') ? by('note').value : ui.draftNote;
      ui.draftAssignee = assignee;
      ui.errors = {};
      if (!note) { ui.errors.note = 'Введите следующий шаг.'; focusAfter('#note'); return; }
      ui.taskPreview = { taskId: activeTask, text: note, assignee };
      focusAfter('#preview-title');
      break;
    }
    case 'previewBack':
      ui.taskPreview = null;
      focusAfter('#note');
      break;
    case 'previewConfirm': {
      const p = ui.taskPreview;
      if (!p) break;
      const st = pstate();
      const recId = `note_${st.notes.length + 1}`;
      const note = { taskId: p.taskId, text: p.text, assignee: p.assignee, time: 'сегодня, 09:46', recId };
      st.notes.push(note);
      st.assignees[p.taskId] = p.assignee;
      persist();
      ui.receipt = { ...note };
      ui.taskPreview = null;
      ui.draftNote = '';
      ui.feedback = `Следующий шаг сохранён в ${p.taskId}`;
      focusAfter('#receipt-title');
      break;
    }
    case 'dismissReceipt':
      ui.receipt = null;
      render();
      break;
    case 'requestDone': {
      const t = taskById(id);
      if (!t) break;
      ui.completion = { taskId: id, ...completionFor(t) };
      focusAfter('#completion-title');
      break;
    }
    case 'dismissCompletion':
      ui.completion = null;
      render();
      break;
    case 'memoryAccept':
      pstate().decision = 'accepted';
      persist();
      ui.feedback = 'Запись принята в память проекта';
      render();
      break;
    case 'memoryReject':
      pstate().decision = 'rejected';
      persist();
      ui.feedback = 'Предложение отклонено';
      render();
      break;
    case 'toggleRecord':
      ui.recordOpen = !ui.recordOpen;
      ui.recordError = '';
      ui.recordDraft = defaultRecordDraft();
      if (ui.recordOpen) focusAfter('#recTitle'); else render();
      break;
    case 'recordCancel':
      ui.recordOpen = false;
      ui.recordError = '';
      render();
      break;
    case 'recordSave': {
      readRecordFields();
      const d = ui.recordDraft;
      ui.recordError = '';
      if (!d.title) ui.recordError = 'Введите название записи.';
      else if (!d.text) ui.recordError = 'Введите текст записи.';
      else if (d.scope === 'global' && !d.ack) ui.recordError = 'Глобальная запись требует явного подтверждения области.';
      if (ui.recordError) { focusAfter('#recTitle'); return; }
      const st = pstate();
      const recId = `mem_${60 + st.records.length}`;
      st.records.push({
        id: recId, title: d.title, text: d.text,
        scope: d.scope === 'global' ? 'Глобальная' : `Проект ${meta().label}`,
        type: MEMORY_TYPES[d.type], rev: 'r1', source: 'Создано вручную',
      });
      persist();
      ui.recordOpen = false;
      ui.recordDraft = defaultRecordDraft();
      ui.feedback = `Запись сохранена в память · ${recId}`;
      render();
      break;
    }
    case 'openSkill':
      activeSkill = id;
      go('Навык');
      break;
    case 'skillBack':
      go('Навыки');
      break;
    case 'astraStart':
      ui.astra = 1;
      focusAfter('#astra-title');
      break;
    case 'astraConfirm':
      ui.astra = 2;
      render();
      break;
    case 'astraCancel':
      ui.astra = 0;
      render();
      break;
    case 'moduleToggle':
      ui.modulePreview = { targetGraphOff: !pstate().graphOff, stale: false };
      focusAfter('#preview-title');
      break;
    case 'moduleCancel':
      ui.modulePreview = null;
      ui.feedback = 'Изменение отменено. Настройки не изменились.';
      render();
      break;
    case 'moduleApply': {
      if (!ui.modulePreview || ui.modulePreview.stale) break;
      const st = pstate();
      st.graphOff = ui.modulePreview.targetGraphOff;
      persist();
      ui.feedback = `Профиль обновлён · Граф знаний ${st.graphOff ? 'выключен' : 'включён'}`;
      ui.modulePreview = null;
      render();
      break;
    }
    case 'moduleExternal':
      if (!ui.modulePreview || ui.modulePreview.stale) break;
      pstate().profile = pstate().profile === 'Базовый' ? 'Расширенный' : 'Базовый';
      persist();
      ui.modulePreview.stale = true;
      focusAfter('#preview-title');
      break;
    case 'moduleRePreview':
      if (ui.modulePreview) { ui.modulePreview.stale = false; focusAfter('#preview-title'); }
      break;
    case 'agentNext': {
      if (ui.agentPerm !== 'operator') break;
      if (by('agentRole')) ui.agent.role = by('agentRole').value;
      if (by('agentGoal')) ui.agent.goal = by('agentGoal').value.trim();
      ui.errors = {};
      if (!ui.agent.goal) { ui.errors.agentGoal = 'Опишите цель задания.'; render(); return; }
      ui.agent.step = 1;
      focusAfter('#preview-title');
      break;
    }
    case 'agentBack':
      ui.agent.step = 0;
      render();
      break;
    case 'agentConfirm':
      if (ui.agentPerm !== 'operator') break;
      ui.agent.step = 2;
      ui.agent.offline = false;
      render();
      break;
    case 'agentApprove':
      if (ui.agentPerm !== 'operator' || ui.agent.offline) break;
      ui.agent.interaction = 'approved';
      ui.agent.step = 3;
      render();
      break;
    case 'agentReject':
      if (ui.agentPerm !== 'operator' || ui.agent.offline) break;
      ui.agent.interaction = 'rejected';
      ui.agent.step = 3;
      render();
      break;
    case 'agentOutput':
      ui.agent.outputRead = true;
      render();
      break;
    case 'agentReturn':
      ui.agent.returned = true;
      ui.feedback = 'Результат возвращён в задачу ATL-44 для независимой проверки';
      render();
      break;
    case 'agentReset':
      ui.agent = defaultAgent();
      ui.agent.step = 0;
      render();
      break;
    case 'agentOffline':
      ui.agent.offline = true;
      focusAfter('#offline-title');
      break;
    case 'agentReconnect':
      ui.agent.offline = false;
      render();
      break;
    default:
      break;
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'note') ui.draftNote = e.target.value;
  if (e.target.id === 'assigneeSelect') ui.draftAssignee = e.target.value;
  if (e.target.id === 'agentGoal') ui.agent.goal = e.target.value;
  if (['recTitle', 'recText', 'recType'].includes(e.target.id)) readRecordFields();
  if (e.target.id === 'recAck') readRecordFields();
});

document.addEventListener('change', (e) => {
  if (e.target.id === 'project') {
    filter = '';
    previous = 'Обзор';
    activeTask = null;
    activeMessage = null;
    activeSkill = null;
    ui = {
      ...ui,
      feedback: '', feedbackError: false, errors: {},
      draftNote: '', draftAssignee: 'Владелец',
      taskPreview: null, receipt: null, completion: null,
      createTask: null, createdTask: null,
      recordOpen: false, recordDraft: defaultRecordDraft(), recordError: '',
      modulePreview: null, astra: 0, agentPerm: 'operator', agent: defaultAgent(),
    };
    go('Обзор');
    return;
  }
  if (e.target.id === 'agentPerm') {
    ui.agentPerm = e.target.value;
    render();
    return;
  }
  if (e.target.id === 'recScope') {
    readRecordFields();
    ui.recordDraft.scope = e.target.value;
    render();
  }
});

/* ---------- boot ---------- */
renderTopbarStatic();
render();
})();

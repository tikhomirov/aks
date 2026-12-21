// Static manifests only. Registering a module must not start its services.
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
    'help', 'version', 'modules', 'mcp', 'init', 'project', 'agent', 'doctor',
    'backup', 'timers', 'export', 'eval', 'selftest', 'uninstall', 'maintain',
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
  {
    id: 'memory', name: 'Память', description: 'Запись и поиск знаний',
    commands: ['remember', 'recall', 'get', 'forget', 'resolve', 'feedback', 'claim', 'release',
      'conflicts', 'handoff', 'board', 'reflect', 'import', 'memory'],
    tools: ['memory_recall', 'memory_get', 'memory_remember'],
    operations: ['remember', 'get', 'recall', 'forget'],
    tables: ['memories', 'memory_conflicts', 'memory_claims', 'memory_operations', 'memory_versions',
      'memory_events', 'memory_links', 'memory_embeddings', 'memory_fts'],
  },
  {
    id: 'skills', name: 'Навыки', description: 'Каталог и инструкции',
    commands: ['skills', 'project skills'],
    tools: ['skills_categories', 'skills_list', 'skills_search', 'skills_get', 'skills_learn'],
    operations: ['skills_categories', 'skills_list', 'skills_search', 'skills_get', 'skills_draft',
      'skills_sync', 'skills_transition', 'skills_router_status', 'skills_router_update',
      'project_skills_list', 'project_skill_get', 'project_skill_draft', 'project_skill_transition', 'project_skills_sync'],
    tables: ['skills', 'project_skills', 'skill_events'],
  },
  { id: 'context', name: 'Контекст', description: 'Лимиты контекста', commands: ['policy'] },
  {
    id: 'tasks', name: 'Задачи', description: 'Доска и статусы', dependencies: ['memory'],
    commands: ['task', 'retro'],
    tools: ['task_board'], operations: ['task_get', 'task_list', 'task_start', 'task_set_dor',
      'task_done', 'task_unblock', 'task_reopen', 'task_report', 'task_assign', 'retro',
      'project_status', 'project_bind', 'project_rebind', 'project_reconcile', 'project_resolve',
      'project_adopt', 'numbering_get', 'numbering_set'],
    tables: ['tasks', 'task_operations', 'task_events', 'task_comments', 'task_artifacts'],
  },
  {
    id: 'quality', name: 'Проверки', description: 'Тесты и приёмка', dependencies: ['tasks'],
    commands: ['test', 'check'],
    operations: ['task_run', 'task_record_test', 'task_repair', 'task_verify', 'task_coverage',
      'task_mutation', 'task_check', 'tdd_status'],
    tables: ['task_tests', 'task_checks', 'test_repairs', 'task_verifications', 'task_runs'],
  },
  {
    id: 'models', name: 'Модели', description: 'Выбор провайдера',
    commands: ['semantic'],
    operations: ['semantic_status', 'semantic_update', 'semantic_reindex'],
  },
  { id: 'orchestrator', name: 'Оркестратор', description: 'Распределение работы', dependencies: ['models', 'tasks'] },
  {
    id: 'strategy', name: 'Стратегия', description: 'Планы и решения', dependencies: ['tasks'],
    commands: ['strategy', 'plan', 'decision', 'drift'],
    tools: ['strategy', 'plan', 'decision'], operations: ['strategy_create', 'strategy_list', 'strategy_get',
      'plan_create', 'plan_list', 'plan_get', 'decision_create', 'decision_list', 'decision_resolve', 'decision_reopen'],
    tables: ['strategies', 'plans', 'decisions', 'decision_options', 'drift_reports'],
  },
  {
    id: 'cycles', name: 'Циклы', description: 'Повторные запуски', dependencies: ['strategy', 'orchestrator'],
    commands: ['cycle'],
    tools: ['cycle'], operations: ['cycle_start', 'cycle_close', 'cycle_list', 'cycle_get', 'cycle_status',
      'cycle_budget_set'],
    tables: ['cycles', 'cycle_budgets'],
  },
  {
    id: 'analytics', name: 'Статистика', description: 'Расходы и метрики',
    commands: ['graph', 'stats'],
    operations: ['graph', 'dashboard'],
  },
  {
    id: 'history', name: 'История', description: 'Поиск по диалогам',
    commands: ['history', 'session', 'ingest'],
    tools: ['history_search'], operations: ['history'],
    tables: ['sessions', 'turns', 'history_fts'],
  },
  {
    id: 'integrations', name: 'Интеграции', description: 'Связь с трекерами',
    commands: ['tracker', 'docs'],
    operations: ['tracker_status', 'tracker_conflicts', 'tracker_sync', 'tracker_resolve', 'tracker_bind',
      'tracker_account_add', 'tracker_test', 'tracker_sync_worker', 'tracker_cloud_read'],
    tables: ['tracker_accounts', 'tracker_projects', 'task_tracker_links', 'tracker_outbox',
      'tracker_conflicts', 'tracker_events', 'doc_links'],
  },
].map(entry => ({ version: '1.0.0', coreApi: 1, ...entry })));

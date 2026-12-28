export default {
  id: 'strategy', version: '1.0.0', coreApi: 1,
  name: 'Стратегия', description: 'Планы и решения', dependencies: ['tasks'],
  commands: ['strategy', 'plan', 'decision', 'drift'],
  tools: ['strategy', 'plan', 'decision'], operations: ['strategy_create', 'strategy_list', 'strategy_get', 'strategy_file_write',
    'plan_create', 'plan_list', 'plan_get', 'decision_create', 'decision_list', 'decision_resolve', 'decision_reopen'],
  tables: ['strategies', 'plans', 'decisions', 'decision_options', 'drift_reports'],
};

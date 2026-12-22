export default {
  id: 'cycles', version: '1.0.0', coreApi: 1,
  name: 'Циклы', description: 'Повторные запуски', dependencies: ['strategy', 'orchestrator'],
  commands: ['cycle'],
  tools: ['cycle'], operations: ['cycle_start', 'cycle_close', 'cycle_list', 'cycle_get', 'cycle_status',
    'cycle_budget_set'],
  tables: ['cycles', 'cycle_budgets'],
};

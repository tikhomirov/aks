export default {
  id: 'quality', version: '1.0.0', coreApi: 1,
  name: 'Проверки', description: 'Тесты и приёмка', dependencies: ['tasks'],
  commands: ['test', 'check'],
  operations: ['task_run', 'task_record_test', 'task_repair', 'task_verify', 'task_coverage',
    'task_mutation', 'task_check', 'tdd_status'],
  tables: ['task_tests', 'task_checks', 'test_repairs', 'task_verifications', 'task_runs'],
};

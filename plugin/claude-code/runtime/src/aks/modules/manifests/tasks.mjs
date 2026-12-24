export default {
  id: 'tasks', version: '1.0.0', coreApi: 1,
  name: 'Задачи', description: 'Доска и статусы', dependencies: ['memory'],
  commands: ['task', 'retro'],
  tools: ['task_board'], operations: ['task_get', 'task_list', 'task_start', 'task_set_dor',
    'task_done', 'task_unblock', 'task_reopen', 'task_report', 'task_assign', 'retro',
    'project_status', 'project_bind', 'project_rebind', 'project_reconcile', 'project_resolve',
    'project_adopt', 'numbering_get', 'numbering_set'],
  tables: ['tasks', 'task_operations', 'task_events', 'task_comments', 'task_artifacts'],
};

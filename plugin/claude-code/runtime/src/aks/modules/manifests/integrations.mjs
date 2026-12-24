export default {
  id: 'integrations', version: '1.0.0', coreApi: 1,
  name: 'Интеграции', description: 'Связь с трекерами',
  commands: ['tracker', 'docs'],
  operations: ['tracker_status', 'tracker_conflicts', 'tracker_sync', 'tracker_resolve', 'tracker_bind',
    'tracker_account_add', 'tracker_test', 'tracker_sync_worker', 'tracker_cloud_read'],
  tables: ['tracker_accounts', 'tracker_projects', 'task_tracker_links', 'tracker_outbox',
    'tracker_conflicts', 'tracker_events', 'doc_links'],
};

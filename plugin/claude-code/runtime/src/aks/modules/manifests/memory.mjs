export default {
  id: 'memory', version: '1.0.0', coreApi: 1,
  name: 'Память', description: 'Запись и поиск знаний',
  commands: ['remember', 'recall', 'get', 'forget', 'resolve', 'feedback', 'claim', 'release',
    'conflicts', 'handoff', 'board', 'reflect', 'import', 'memory'],
  tools: ['memory_recall', 'memory_get', 'memory_remember'],
  operations: ['remember', 'get', 'recall', 'forget'],
  tables: ['memories', 'memory_conflicts', 'memory_claims', 'memory_operations', 'memory_versions',
    'memory_events', 'memory_links', 'memory_embeddings', 'memory_fts'],
};

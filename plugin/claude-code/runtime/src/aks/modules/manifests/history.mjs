export default {
  id: 'history', version: '1.0.0', coreApi: 1,
  name: 'История', description: 'Поиск по диалогам',
  commands: ['history', 'session', 'ingest', 'capture'],
  tools: ['history_search'], operations: ['history'],
  tables: ['sessions', 'turns', 'history_fts'],
};

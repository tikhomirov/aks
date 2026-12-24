export default {
  id: 'skills', version: '1.0.0', coreApi: 1,
  name: 'Навыки', description: 'Каталог и инструкции',
  commands: ['skills', 'project skills'],
  tools: ['skills_categories', 'skills_list', 'skills_search', 'skills_get', 'skills_learn'],
  operations: ['skills_categories', 'skills_list', 'skills_search', 'skills_get', 'skills_draft',
    'skills_sync', 'skills_transition', 'skills_router_status', 'skills_router_update',
    'project_skills_list', 'project_skill_get', 'project_skill_draft', 'project_skill_transition', 'project_skills_sync'],
  tables: ['skills', 'project_skills', 'skill_events'],
};

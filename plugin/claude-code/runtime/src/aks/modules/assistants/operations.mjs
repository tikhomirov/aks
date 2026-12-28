const ROLE_READ_OPERATIONS = [
  'status', 'dashboard', 'graph', 'semantic_status',
  'recall', 'get', 'history', 'project_status', 'tdd_status',
  'task_get', 'task_list', 'task_comments', 'task_artifacts', 'retro',
  'skills_categories', 'skills_list', 'skills_search', 'skills_get', 'skills_router_status',
  'project_skills_list', 'project_skill_get',
  'strategy_list', 'strategy_get', 'plan_list', 'plan_get',
  'cycle_list', 'cycle_get', 'cycle_status', 'decision_list',
  'tracker_status', 'tracker_conflicts', 'numbering_get',
];
const ORCHESTRATOR_OPERATIONS = new Set([
  ...ROLE_READ_OPERATIONS,
  'remember', 'forget', 'skills_draft', 'skills_transition', 'skills_sync', 'skills_router_update',
  'project_skill_draft', 'project_skill_transition', 'project_skills_sync',
  'project_adopt', 'project_bind', 'project_rebind', 'project_reconcile', 'project_resolve',
  'task_start', 'task_set_dor', 'task_assign', 'task_report', 'task_repair',
  'task_unblock', 'task_reopen', 'task_done',
  'cycle_start', 'cycle_close',
  'decision_create', 'decision_resolve', 'decision_reopen',
  'tracker_sync', 'tracker_resolve',
]);
const ROLE_OPERATION_POLICY = {
  strategist: new Set([...ROLE_READ_OPERATIONS, 'strategy_file_write']),
  orchestrator: ORCHESTRATOR_OPERATIONS,
  planner: new Set([
    ...ROLE_READ_OPERATIONS,
    'remember', 'forget',
    'plan_create', 'task_start', 'task_set_dor', 'task_assign',
    'cycle_start', 'cycle_close',
    'decision_create',
  ]),
  'test-writer': new Set([
    ...ROLE_READ_OPERATIONS,
    'remember', 'forget', 'task_record_test', 'task_run', 'project_skill_draft',
  ]),
  implementer: new Set([
    ...ROLE_READ_OPERATIONS,
    'remember', 'forget', 'task_record_test', 'task_run', 'task_coverage', 'task_mutation',
    'task_check', 'task_report', 'project_skill_draft',
  ]),
  verifier: new Set([...ROLE_READ_OPERATIONS, 'task_verify']),
  researcher: new Set([...ROLE_READ_OPERATIONS]),
};

export function operationsFor(profile) {
  const operations = [...ROLE_OPERATION_POLICY[profile === 'architect' ? 'planner' : profile]];
  if (profile !== 'strategist') operations.push('handoff', 'claim', 'release');
  if (['implementer', 'test-writer', 'orchestrator', 'planner', 'architect'].includes(profile)) {
    operations.push('task_comment_add', 'task_comment_update', 'task_comment_delete',
      'task_artifact_add', 'task_artifact_update', 'task_artifact_delete');
  }
  return operations;
}

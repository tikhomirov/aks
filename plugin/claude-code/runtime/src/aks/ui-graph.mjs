import { openMemory } from './db.mjs';
import { buildGraph } from './modules/analytics/graph.mjs';
import { listProjects, projectById } from './modules/projects/index.mjs';

export function queryGraph(p, params) {
  const db = openMemory({ readOnly: true, p });
  try {
    const key = params.get('project')?.trim() || 'all';
    const project = key === 'all' ? null : projectById(db, key);
    if (key !== 'all' && (!project || project.archived_at != null)) {
      return { nodes: [], edges: [], truncated: false };
    }

    // Core project filters also include global knowledge. The UI project
    // selector narrows every node and edge to that project alone.
    const allowed = project ? [project.id] : listProjects(db).map(row => row.id);
    const ids = new Set(allowed);
    const graph = buildGraph(db, {
      projectIds: project ? allowed : null,
      channels: ['shared', 'handoff'],
      limit: 5000,
    });
    const nodes = graph.nodes
      .filter(node => node.project_id == null ? !project : ids.has(node.project_id))
      .map(({ id, kind, label, project_id, status, updated_at }) => ({
        id, kind, label, project_id, status, updated_at: updated_at ?? null,
      }));
    const visible = new Set(nodes.map(node => node.id));
    const edges = graph.edges
      .filter(edge => visible.has(edge.source) && visible.has(edge.target))
      .map(({ source, target, relation }) => ({ source, target, relation }));
    return { nodes, edges, truncated: graph.meta.truncated };
  } finally {
    db.close();
  }
}

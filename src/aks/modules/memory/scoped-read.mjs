// Local host delegation is project/shared only; this reader owns no connection.
export function readProjectSharedMemory(db, { projectId }, id) {
  if (typeof projectId !== 'string' || !projectId.trim()) throw new Error('Registered project ID binding is required');
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const memory = db.prepare(`
    SELECT * FROM memories
    WHERE id = ? AND project_id = ? AND scope = 'project' AND channel = 'shared'
  `).get(id, projectId);
  if (!memory) return null;
  const versions = db.prepare('SELECT revision, changed_at, changed_by, note FROM memory_versions WHERE memory_id = ? ORDER BY revision DESC').all(id);
  const links = db.prepare(`
    SELECT l.relation, m.id, m.title, m.scope
    FROM memory_links l JOIN memories m ON m.id = l.to_id
    WHERE l.from_id = ? AND m.project_id = ? AND m.scope = 'project' AND m.channel = 'shared'
    UNION ALL
    SELECT l.relation, m.id, m.title, m.scope
    FROM memory_links l JOIN memories m ON m.id = l.from_id
    WHERE l.to_id = ? AND m.project_id = ? AND m.scope = 'project' AND m.channel = 'shared'
  `).all(id, projectId, id, projectId);
  return { ...memory, metadata: memory.metadata ? JSON.parse(memory.metadata) : null, versions, links };
}

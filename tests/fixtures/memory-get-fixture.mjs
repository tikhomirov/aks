import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKnowledgeStore } from '../../src/aks/api.mjs';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';

export function memoryGetFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-bound-get-'));
  const home = path.join(root, 'profile');
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createKnowledgeStore({ home });
  let a, b, parent, foreign, outgoing, incoming, unsupported, handoff;
  const lifecycle = [];
  try {
    a = store.bindProject({ serverId: 'fixture', externalProjectId: 'a', name: 'Alpha', path: cwd });
    b = store.bindProject({ serverId: 'fixture', externalProjectId: 'b', name: 'Beta' });
    const save = (projectId, key) => store.remember({ projectId }, { text: `${key} fixture body`, title: key, key }).memory;
    parent = save(a.id, 'parent');
    store.remember({ projectId: a.id }, { text: 'parent revised fixture body', title: 'parent', key: 'parent', replace: true, expectedRevision: 1 });
    outgoing = save(a.id, 'outgoing');
    incoming = save(a.id, 'incoming');
    foreign = save(b.id, 'foreign');
    unsupported = store.remember({}, { scope: 'global', text: 'global fixture body', key: 'global' }).memory;
    handoff = store.remember({ projectId: a.id }, { text: 'handoff fixture body', key: 'handoff', channel: 'handoff' }).memory;
    for (const kind of ['archived', 'expired']) {
      lifecycle.push({ kind, admitted: save(a.id, `${kind}-admitted`), denied: save(b.id, `${kind}-denied`) });
    }
  } finally { store.close(); }
  const db = openMemory({ p: paths({ home }) });
  try {
    for (const { kind, admitted, denied } of lifecycle) {
      for (const row of [admitted, denied]) {
        if (kind === 'archived') db.prepare("UPDATE memories SET status = 'archived', updated_at = ? WHERE id = ?").run(946684800000, row.id);
        else db.prepare('UPDATE memories SET expires_at = ?, updated_at = ? WHERE id = ?').run(946684800000, 946684800000, row.id);
      }
    }
    const link = db.prepare('INSERT INTO memory_links(from_id,to_id,relation,created_at) VALUES(?,?,?,?)');
    for (const [from, to] of [[parent, outgoing], [incoming, parent], [parent, foreign], [foreign, parent], [parent, unsupported], [unsupported, parent]]) {
      link.run(from.id, to.id, 'related', 1);
    }
  } finally { db.close(); }
  const env = { ...process.env, HOME: path.join(root, 'home'), AKS_HOME: home,
    XDG_CONFIG_HOME: path.join(root, 'config'), XDG_DATA_HOME: path.join(root, 'data'),
    XDG_STATE_HOME: path.join(root, 'state'), XDG_CACHE_HOME: path.join(root, 'cache'), AKS_PROJECT_ID: a.id };
  delete env.AKS_MCP_DISABLE;
  return { root, home, cwd, env, a, b, parent, foreign, outgoing, incoming, unsupported, handoff, lifecycle };
}

// Record executed detail queries, not SQL preparation or source-file text.
export function observedDatabase(db) {
  const detailReads = [];
  const linkRows = [];
  return { detailReads, linkRows, db: { prepare(sql) {
    const statement = db.prepare(sql);
    return new Proxy(statement, { get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      return (...args) => {
        if (['get', 'all', 'iterate'].includes(key) && /\b(memory_versions|memory_links)\b/i.test(sql)) detailReads.push(sql);
        const result = value.apply(target, args);
        if (/\bmemory_links\b/i.test(sql) && key === 'iterate') {
          return (function* () {
            for (const row of result) { linkRows.push(row); yield row; }
          })();
        }
        if (/\bmemory_links\b/i.test(sql) && ['get', 'all'].includes(key)) {
          linkRows.push(...(Array.isArray(result) ? result : result ? [result] : []));
        }
        return result;
      };
    } });
  } } };
}

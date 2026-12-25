import { configuredRetentionDays, metaGet, metaSet, transaction } from '../../db.mjs';
import { now } from '../../util.mjs';

function normalizeRetentionDays(value) {
  const days = Number(value);
  return Number.isFinite(days) && days > 0 ? days : null;
}

function archive(db, id, actor, note) {
  const changed = db.prepare("UPDATE memories SET status = 'archived', updated_at = ? WHERE id = ? AND status = 'active'").run(now(), id);
  if (Number(changed.changes) > 0) {
    db.prepare('INSERT INTO memory_events(memory_id, action, actor, note, created_at) VALUES(?,?,?,?,?)').run(id, 'archived', actor, note, now());
  }
}

export function maintain(memoryDb, historyDb, {
  dryRun = false,
  vacuum = false,
  archiveAutoProposed = false,
  proposedOlderDays = 0,
  retentionDays,
  p,
} = {}) {
  const retention = retentionDays === undefined
    ? configuredRetentionDays(p)
    : normalizeRetentionDays(retentionDays);
  const stats = {
    deduped: 0, decayed: 0, stale: 0, archived: 0, proposedArchived: 0, claimsExpired: 0,
    retainedMemories: 0, retainedTurns: 0, retentionDays: retention, reindexed: false, vacuumed: false,
  };
  const days = Math.max(0, Number(proposedOlderDays) || 0);
  const apply = () => {
    if (archiveAutoProposed) {
      const cutoff = days > 0 ? now() - days * 86400000 : null;
      const rows = (cutoff
        ? memoryDb.prepare("SELECT id FROM memories WHERE status = 'proposed' AND source LIKE 'reflect:%' AND confidence <= 0.5 AND created_at <= ?").all(cutoff)
        : memoryDb.prepare("SELECT id FROM memories WHERE status = 'proposed' AND source LIKE 'reflect:%' AND confidence <= 0.5").all());
      stats.proposedArchived = rows.length;
      if (!dryRun) {
        for (const row of rows) {
          const changed = memoryDb.prepare("UPDATE memories SET status = 'archived', updated_at = ?, revision = revision + 1 WHERE id = ? AND status = 'proposed'").run(now(), row.id);
          if (Number(changed.changes) > 0) {
            memoryDb.prepare('INSERT INTO memory_events(memory_id, action, actor, note, created_at) VALUES(?,?,?,?,?)')
              .run(row.id, 'archived', 'maintain', 'auto-proposed', now());
          }
        }
      }
    }
    const stamp = now();
    if (dryRun) {
      const row = memoryDb.prepare("SELECT COUNT(*) AS count FROM memory_claims WHERE status = 'active' AND expires_at <= ?").get(stamp);
      stats.claimsExpired = Number(row?.count ?? 0);
    } else {
      const changed = memoryDb.prepare("UPDATE memory_claims SET status = 'expired', updated_at = ? WHERE status = 'active' AND expires_at <= ?").run(stamp, stamp);
      stats.claimsExpired = Number(changed.changes ?? 0);
    }

    if (retention) {
      const cutoff = stamp - retention * 86400000;
      const oldMemories = memoryDb.prepare(`
        SELECT id FROM memories
        WHERE status IN ('active', 'proposed', 'disputed', 'stale')
          AND COALESCE(updated_at, created_at) < ?
      `).all(cutoff);
      stats.retainedMemories = oldMemories.length;
      if (!dryRun) {
        for (const row of oldMemories) {
          const changed = memoryDb.prepare(`
            UPDATE memories SET status = 'archived', updated_at = ?, revision = revision + 1
            WHERE id = ? AND status IN ('active', 'proposed', 'disputed', 'stale')
          `).run(now(), row.id);
          if (Number(changed.changes) > 0) {
            memoryDb.prepare('INSERT INTO memory_events(memory_id, action, actor, note, created_at) VALUES(?,?,?,?,?)')
              .run(row.id, 'archived', 'retention', `retentionDays ${retention}`, now());
          }
        }
      }
      const hasTurns = Boolean(historyDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'turns'").get());
      if (hasTurns) {
        if (dryRun) {
          const row = historyDb.prepare('SELECT COUNT(*) AS count FROM turns WHERE ts < ?').get(cutoff);
          stats.retainedTurns = Number(row?.count ?? 0);
        } else {
          const changed = historyDb.prepare('DELETE FROM turns WHERE ts < ?').run(cutoff);
          stats.retainedTurns = Number(changed.changes ?? 0);
        }
      }
    }

    const groups = memoryDb.prepare(`
      SELECT scope, COALESCE(project_id, '') AS project_id, COALESCE(domain, '') AS domain,
        COALESCE(channel, 'shared') AS channel, task_id, agent_id, key, COUNT(*) AS count
      FROM memories WHERE status = 'active'
      GROUP BY scope, COALESCE(project_id, ''), COALESCE(domain, ''), COALESCE(channel, 'shared'), task_id, agent_id, key
      HAVING COUNT(*) > 1
    `).all();
    for (const group of groups) {
      const rows = memoryDb.prepare(`
        SELECT * FROM memories
        WHERE scope = ? AND COALESCE(project_id, '') = ? AND COALESCE(domain, '') = ? AND key = ? AND status = 'active'
          AND COALESCE(channel, 'shared') = ? AND task_id IS ? AND agent_id IS ?
        ORDER BY confidence DESC, updated_at DESC, id DESC
      `).all(group.scope, group.project_id, group.domain, group.key, group.channel, group.task_id, group.agent_id);
      for (const row of rows.slice(1)) {
        stats.deduped += 1;
        if (!dryRun) archive(memoryDb, row.id, 'maintain', `duplicate of ${rows[0].id}`);
      }
    }

    const cutoff = now() - 90 * 86400000;
    const candidates = memoryDb.prepare(`
      SELECT * FROM memories WHERE status = 'active' AND type IN ('rule', 'lesson', 'fact')
        AND COALESCE(source, '') NOT LIKE '%user%' AND COALESCE(source, '') NOT LIKE 'legacy:%'
        AND COALESCE(verified_at, updated_at) < ?
    `).all(cutoff);
    for (const row of candidates) {
      const confidence = Math.max(0, Number(row.confidence) * 0.9);
      stats.decayed += 1;
      if (confidence < 0.3) stats.stale += 1;
      if (!dryRun) {
        memoryDb.prepare("UPDATE memories SET confidence = ?, status = ?, updated_at = ? WHERE id = ?")
          .run(confidence, confidence < 0.3 ? 'stale' : 'active', now(), row.id);
      }
    }

    const quotas = { global: 200, domain: 300, project: 500 };
    for (const [scope, quota] of Object.entries(quotas)) {
      const groupsForScope = memoryDb.prepare(`
        SELECT COALESCE(project_id, '') AS project_id, COALESCE(domain, '') AS domain, COUNT(*) AS count
        FROM memories WHERE status = 'active' AND scope = ?
        GROUP BY COALESCE(project_id, ''), COALESCE(domain, '')
        HAVING COUNT(*) > ?
      `).all(scope, quota);
      for (const group of groupsForScope) {
        const rows = memoryDb.prepare(`
          SELECT id FROM memories WHERE status = 'active' AND scope = ?
            AND COALESCE(project_id, '') = ? AND COALESCE(domain, '') = ?
          ORDER BY (confidence * 0.6 + MIN(evidence_count, 20) * 0.01) DESC, updated_at DESC
        `).all(scope, group.project_id, group.domain);
        for (const row of rows.slice(quota)) {
          stats.archived += 1;
          if (!dryRun) archive(memoryDb, row.id, 'maintain', `quota ${scope}`);
        }
      }
    }
  };

  if (dryRun) apply();
  else transaction(memoryDb, apply);

  if (!dryRun) {
    try {
      memoryDb.exec("INSERT INTO memory_fts(memory_fts) VALUES('rebuild')");
      historyDb.exec("INSERT INTO history_fts(history_fts) VALUES('rebuild')");
      stats.reindexed = true;
    } catch { /* ignore */ }
    try { memoryDb.exec('PRAGMA wal_checkpoint(TRUNCATE)'); historyDb.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
    if (vacuum) {
      try { memoryDb.exec('VACUUM'); historyDb.exec('VACUUM'); stats.vacuumed = true; } catch { /* ignore */ }
    }
    metaSet(memoryDb, 'maintain.last', String(now()));
  }
  return { ...stats, dryRun };
}

export function curateSkills(memoryDb, { dryRun = false, days = 90 } = {}) {
  const cutoff = now() - days * 86400000;
  const rows = memoryDb.prepare(`
    SELECT * FROM skills WHERE status = 'active' AND origin = 'agent' AND locked = 0
      AND COALESCE(last_used, created_at) < ?
  `).all(cutoff);
  const archived = rows.map((row) => ({ id: row.id, name: row.name, lastUsed: row.last_used }));
  if (!dryRun) {
    transaction(memoryDb, () => {
      for (const row of rows) {
        const changed = memoryDb.prepare("UPDATE skills SET status = 'archived', updated_at = ? WHERE id = ? AND status = 'active'").run(now(), row.id);
        if (Number(changed.changes) > 0) {
          memoryDb.prepare('INSERT INTO skill_events(skill_id, action, note, created_at) VALUES(?,?,?,?)').run(row.id, 'curator-archive', `unused ${days}d`, now());
        }
      }
    });
  }
  return { archived, dryRun, days };
}

import fs from 'node:fs';
import { configuredPrivatePatterns, configuredSummaries, openHistory, openMemory } from '../../db.mjs';
import { paths } from '../../paths.mjs';
import { truncate } from '../../util.mjs';
import { readBootstrap } from '../context/policy.mjs';
import { ingestClaudeCode } from '../history/index.mjs';
import { BOOTSTRAP_TOKEN_BUDGET, composeBootstrap, recentWorkPointer, summarizeSessions } from '../history/summaries.mjs';

const EVENT_ALIASES = {
  'session-start': 'session-start',
  SessionStart: 'session-start',
  'user-prompt-submit': 'user-prompt-submit',
  UserPromptSubmit: 'user-prompt-submit',
  stop: 'stop',
  Stop: 'stop',
  'session-end': 'session-end',
  SessionEnd: 'session-end',
};

function parsePayload(stdin) {
  try {
    const value = JSON.parse(String(stdin ?? ''));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/**
 * Handle one Claude Code hook event. Never throws: broken input, missing
 * transcripts or database errors are reported in the result and the hook
 * exits cleanly.
 */
export function handleClaudeHook(event, stdin = '', { p = paths(), cwd = process.cwd() } = {}) {
  try {
    const normalized = EVENT_ALIASES[event] ?? null;
    const payload = parsePayload(stdin);
    const config = configuredSummaries(p);
    if (normalized === 'session-start') {
      let pointerText = '';
      if (config.enabled) {
        const historyDb = openHistory({ readOnly: true, p });
        try {
          pointerText = recentWorkPointer(historyDb, { config, maxTokens: 160 }).text;
        } finally {
          historyDb.close();
        }
      }
      const context = pointerText
        ? composeBootstrap(readBootstrap(p), pointerText, BOOTSTRAP_TOKEN_BUDGET)
        : truncate(readBootstrap(p), 2000);
      return {
        event: normalized,
        output: {
          hookSpecificOutput: {
            hookEventName: 'SessionStart',
            additionalContext: context,
          },
        },
      };
    }
    if (!normalized) return { event: null, output: null };
    const transcriptPath = payload.transcript_path ?? payload.transcriptPath ?? payload.transcript;
    if (!transcriptPath || !fs.existsSync(String(transcriptPath))) {
      return { event: normalized, output: null, skipped: true, reason: 'transcript not found' };
    }
    const sessionId = payload.session_id ?? payload.sessionId ?? null;
    const projectCwd = payload.cwd ?? cwd;
    const memoryDb = openMemory({ p });
    const historyDb = openHistory({ p });
    try {
      const privatePatterns = configuredPrivatePatterns(p);
      const result = ingestClaudeCode(historyDb, memoryDb, {
        file: String(transcriptPath),
        sessionId,
        cwd: projectCwd,
        privatePatterns,
      });
      if (config.enabled) {
        result.summaries = summarizeSessions(historyDb, {
          config, privatePatterns, sessionId: sessionId ?? undefined,
        });
      }
      return { event: normalized, output: null, result };
    } finally {
      memoryDb.close();
      historyDb.close();
    }
  } catch (error) {
    return { event: EVENT_ALIASES[event] ?? null, output: null, error: error.message };
  }
}

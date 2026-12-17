# AKS-6. claude-mem migration, project skills, roles, workflow docs

## 1. Why
Завершить единый контур AKS для BB: перенести историю claude-mem из legacy-проектов в canonical-проекты по папкам, разделить глобальные и проектные навыки, добавить роли/assignee задачам и зафиксировать рабочий процесс в документации.

## 2. What we did and how
- `src/aks/history.mjs`: импорт claude-mem через `sdk_sessions` (cwd, worktree/base, name fallback), импорт `user_prompts`, сессии `cm:*`, дедупликация, remap всех существующих turns по source_path, обновление project_id у сессий; оптимизированы проверки существующих turns (без O(N²) запросов).
- CLI: `aks import claude-mem [--dry-run] [--apply]` с backup и отчётом; `projects.archived_at`, `aks project prune-legacy [--dry-run] [--apply]`.
- `src/aks/project-skills.mjs` + schema `project_skills`: проектные навыки — реальные файлы `<project>/.agents/skills/<name>/SKILL.md`, отдельный scope, конфликт с глобальными именами, draft→active→archived; `projectSkillsList/Get/Draft/Transition/Sync`, CLI `aks project skills ...`; `project init/link` больше не дублируют глобальные симлинки.
- Роли задач: additive-колонки `role/assignee/kind`, `taskStart`/`taskAssign`, CLI `--role/--assignee/--kind`, self-verify блокируется по `assignee` vs `agentId`.
- Добавлен кастомный системный навык `skills/internal/grill-me/SKILL.md` (3–5 вопросов для простой задачи, 5–8 для средней, с дефолтами; факты искать самому).
- В `skills/sources.json` добавлен curated-источник `mattpocock/skills` (19 применимых навыков, исключены конфликтующие имена); лимит активных навыков поднят до 60.
- Написан `docs/aks-workflow.md`; обновлены README/docs/шаблоны.
- Production: backup, `aks import claude-mem --apply` (30 293 turns, 4 973 prompts, remap 2 960), `aks project prune-legacy --apply` (15 пустых legacy архивировано), `aks skills sync --update` (установлены grill-me + 19 mattpocock навыков, active 49/60), sync проектных навыков для активных проектов.

## 3. Result
- История claude-mem привязана к canonical-проектам по cwd/папкам; неразрешённые пути (отсутствующие папки/кэши) остались в legacy и не потеряны.
- Только пустые legacy-проекты архивированы; archived скрыты из списка и duplicate detection.
- Проектные и глобальные навыки разделены; агент видит оба набора, но не может менять глобальные.
- Проверки: `npm run check`, `npm test` — 54/54.

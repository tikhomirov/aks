#!/usr/bin/env bash
set -euo pipefail

AKS_REPO_URL="${AKS_REPO_URL:-https://github.com/tikhomirov/aks.git}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY_RUN=0
OFFLINE=0
PASSTHRU=()
SKILLS_REPO_URL="${AKS_SKILLS_REPO_URL:-}"

usage() {
  cat <<'EOF'
AKS installer

Usage:
  ./install.sh [options] [aks init options]

Options:
  --dry-run              Show the plan without writing files
  --no-skills            Install AKS only, without skill sources
  --update-skills        Pull latest skill sources before syncing
  --skills-repo <url>    Override the own skills repository URL or path
  --offline              Do not use network; use local copies and cache
  --help, -h             Show this help

Examples:
  ./install.sh --dry-run
  ./install.sh --agents opencode --no-import
  ./install.sh --skills-repo git@github.com:me/my-skills.git
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1; PASSTHRU+=("$1"); shift ;;
    --offline) OFFLINE=1; PASSTHRU+=("$1"); shift ;;
    --no-skills|--update-skills) PASSTHRU+=("$1"); shift ;;
    --skills-repo)
      [ $# -ge 2 ] || { echo "! --skills-repo требует URL"; exit 1; }
      SKILLS_REPO_URL="$2"; shift 2 ;;
    --skills-repo=*) SKILLS_REPO_URL="${1#*=}"; shift ;;
    --help|-h) usage; exit 0 ;;
    *) PASSTHRU+=("$1"); shift ;;
  esac
done

TEMP_DIRS=()
cleanup() {
  for dir in "${TEMP_DIRS[@]:-}"; do
    [ -n "$dir" ] || continue
    rm -rf "$dir"
  done
  return 0
}
trap cleanup EXIT

fetch_repo() {
  local url="$1" dir="$2" label="$3"
  if [ "$OFFLINE" -eq 1 ]; then
    [ -d "$dir/.git" ] && return 0
    echo "! $label: нет локальной копии, offline не позволяет скачать"
    return 1
  fi
  if [ -d "$dir/.git" ]; then
    echo "⬆ Обновляю $label..."
    git -C "$dir" pull --ff-only >/dev/null 2>&1 || echo "! $label: не удалось обновить, использую текущую версию"
    return 0
  fi
  echo "⬇ Скачиваю $label..."
  mkdir -p "$(dirname "$dir")"
  git clone --depth 1 "$url" "$dir" >/dev/null 2>&1 || {
    echo "! $label: не удалось скачать $url"
    return 1
  }
}

ensure_deps() {
  local dir="$1"
  [ -d "$dir/node_modules/yaml" ] && return 0
  if [ "$OFFLINE" -eq 1 ]; then
    echo "! $dir: нет зависимостей, offline не позволяет установить npm-пакеты"
    return 1
  fi
  echo "📦 Устанавливаю зависимости..."
  (cd "$dir" && npm install --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null 2>&1) || {
    echo "! Не удалось установить зависимости в $dir"
    return 1
  }
}

if [ -x "$SCRIPT_DIR/bin/aks" ] && [ -d "$SCRIPT_DIR/src/aks" ]; then
  SRC="$SCRIPT_DIR"
else
  if [ "$DRY_RUN" -eq 1 ]; then
    SRC="$(mktemp -d "${TMPDIR:-/tmp}/aks-install-XXXXXX")"
    TEMP_DIRS+=("$SRC")
  else
    SRC="${AKS_REPO_DIR:-$HOME/.local/share/aks/repo}"
  fi
  fetch_repo "$AKS_REPO_URL" "$SRC" "AKS" || exit 1
fi
ensure_deps "$SRC" || exit 1

cd "$SRC"
echo "🧠 Настраиваю AKS..."
if [ -n "$SKILLS_REPO_URL" ]; then
  AKS_SKILLS_REPO_URL="$SKILLS_REPO_URL" node "$SRC/bin/aks" init ${PASSTHRU[@]+"${PASSTHRU[@]}"}
else
  node "$SRC/bin/aks" init ${PASSTHRU[@]+"${PASSTHRU[@]}"}
fi

if [ "$DRY_RUN" -eq 0 ]; then
  echo "✨ Готово. Проверь: aks doctor"
fi

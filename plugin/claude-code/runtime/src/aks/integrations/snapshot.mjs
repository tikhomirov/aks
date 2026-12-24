// Tracker sync snapshot helpers. Pure functions: no DB or network access.
// Snapshot stores the base values of the last successful synchronization
// separately for the local AKS side and the remote tracker side, which makes
// three-way checks (base / local / remote) possible without guessing.

// Keep in sync with tasks.mjs DESCRIPTION_LIMIT; duplicated to keep this
// module pure and free of imports from the task layer.
const DESCRIPTION_LIMIT = 100;

function parseJsonObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value ?? '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function canonicalDescription(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, DESCRIPTION_LIMIT);
}

export function cloneBase(base) {
  return {
    local: {
      description: String(base?.local?.description ?? ''),
      status: base?.local?.status ?? null,
    },
    remote: {
      description: String(base?.remote?.description ?? ''),
      status: base?.remote?.status ?? null,
    },
  };
}

export function parseSnapshot(raw) {
  const object = parseJsonObject(raw);
  const base = object.base;
  if (
    base
    && typeof base === 'object'
    && base.local && typeof base.local === 'object'
    && base.remote && typeof base.remote === 'object'
  ) {
    return {
      recognized: true,
      version: 2,
      remote_version: object.remote_version ?? object.remoteVersion ?? null,
      base: cloneBase(base),
      raw: object,
    };
  }
  return {
    recognized: false,
    version: null,
    remote_version: object.remote_version ?? object.remoteVersion ?? object.updated ?? null,
    base: null,
    raw: object,
  };
}

export function buildSnapshot(base, remoteVersion = null, extra = {}) {
  const object = extra && typeof extra === 'object' && !Array.isArray(extra) ? extra : {};
  return {
    ...object,
    version: 2,
    remote_version: remoteVersion === undefined ? null : remoteVersion,
    base: cloneBase(base),
  };
}

export function mapImportedMemoryType(value, types) {
  const raw = String(value ?? '').toLowerCase();
  if (types.includes(raw)) return raw;
  if (raw === 'correction') return 'feedback';
  if (raw === 'user') return 'preference';
  if (raw === 'project') return 'decision';
  return 'fact';
}

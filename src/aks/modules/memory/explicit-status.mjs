export function assertProposedStatus(status) {
  if (status !== 'proposed') throw new Error('Memory must be proposed to resolve');
}

export function isArchivedStatus(status) {
  return status === 'archived';
}

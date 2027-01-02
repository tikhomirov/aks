// Local stdio delegation is project/shared only; this adapter owns no connection.
import { recallProjectSharedCore } from './index.mjs';

export function recallProjectSharedMemory(db, { projectId }, input = {}) {
  return recallProjectSharedCore(db, projectId, input);
}

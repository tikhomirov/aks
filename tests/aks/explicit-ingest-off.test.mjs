import test from 'node:test';
import { fixture, scenarios, rollbackCompanion } from '../fixtures/explicit-ingest.mjs';
for (const [name, title] of Object.entries({create:'explicit owner ingest commits with optional modules OFF',replay:'operation replay survives process exit without reinforcement',reinforce:'intentional reinforcement remains distinct from replay',reads:'fresh A and B bound read processes observe only committed project data',invalid:'invalid owner input has no logical write effects',fault:'late SQLite ledger failure rolls back writes and emits no success ack'})) {
  test(title,t => scenarios(fixture(t),name));
}
test('same-live-connection rollback clears memory event FTS and sequence before next transaction',t => rollbackCompanion(fixture(t)));

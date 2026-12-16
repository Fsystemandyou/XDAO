import assert from 'node:assert/strict';
import { it } from 'node:test';
import { backupName, outdated } from '../src/backup';

it('keeps the newest copies and never touches other files', () => {
  const days = Array.from({ length: 9 }, (_, i) => backupName(new Date(Date.UTC(2026, 11, 10 + i, 4, 5))));
  assert.equal(days[0], 'xdao-2026-12-10-0405.dump');
  assert.deepEqual(outdated([...days, 'notes.txt', 'xdao-2026-12-01-0405.dump.part'], 7), [days[1], days[0]]);
  assert.deepEqual(outdated(days.slice(0, 3), 7), []);
});

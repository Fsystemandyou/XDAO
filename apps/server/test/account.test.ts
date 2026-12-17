import assert from 'node:assert/strict';
import { it } from 'node:test';
import { currentThread, forThread } from '../src/llm/account';

it('keeps the calls of threads that run at the same time apart', async () => {
  const after = async (ms: number) => {
    await new Promise((r) => setTimeout(r, ms));
    return currentThread();
  };
  assert.deepEqual(await Promise.all([forThread(1, () => after(20)), forThread(2, () => after(5)), after(1)]), [1, 2, null]);
});

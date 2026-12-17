/** Whose work a model call is: everything called inside `forThread` is written down to that thread. */
import { AsyncLocalStorage } from 'node:async_hooks';

const thread = new AsyncLocalStorage<number>();

export const forThread = <T>(id: number, work: () => Promise<T>): Promise<T> => thread.run(id, work);
export const currentThread = (): number | null => thread.getStore() ?? null;

/**
 * Dispatcher: once a minute decides which sources to read and which posts to
 * re-measure, and queues that work for collector agents.
 *   npm run worker
 * Run one copy. A second copy notices the first and exits.
 */
import { pool } from './db';
import { migrate } from './migrate';
import { planNiche } from './collect/planner';
import { requeueStaleTasks } from './collect/tasks';

const TICK_MS = 60_000;
/** Arbitrary constant: the advisory lock that marks "a dispatcher is running". */
const DISPATCHER_LOCK = 7411001;

let stopping = false;
const log = (msg: string) => console.log(`${new Date().toISOString()} [dispatcher] ${msg}`);

async function tick(): Promise<void> {
  const stale = await requeueStaleTasks();
  if (stale > 0) log(`вернул в очередь зависших заданий: ${stale}`);

  const niches = await pool.query<{ id: number; slug: string; window_hours: number; min_views: string }>(
    'select id, slug, window_hours, min_views from niches order by id',
  );
  for (const n of niches.rows) {
    const plan = await planNiche({ id: n.id, windowHours: n.window_hours, minViews: Number(n.min_views) });
    if (plan.sourceReads > 0 || plan.remeasureTasks > 0) {
      log(`${n.slug}: чтений источников ${plan.sourceReads}, заданий на перемер ${plan.remeasureTasks}`);
    }
  }
}

async function main(): Promise<void> {
  await migrate();

  // The lock lives as long as this connection, so a crashed dispatcher frees it by itself.
  const lockClient = await pool.connect();
  const got = await lockClient.query<{ locked: boolean }>('select pg_try_advisory_lock($1) as locked', [DISPATCHER_LOCK]);
  if (!got.rows[0]?.locked) {
    log('другой диспетчер уже работает, выхожу');
    lockClient.release();
    return;
  }

  log('запущен');
  const stop = () => {
    stopping = true;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  while (!stopping) {
    try {
      await tick();
    } catch (err) {
      // One bad tick (database restart, network drop) must not stop the dispatcher.
      log(`ошибка: ${err instanceof Error ? err.message : String(err)}`);
    }
    for (let waited = 0; waited < TICK_MS && !stopping; waited += 1000) {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  lockClient.release();
  log('остановлен');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());

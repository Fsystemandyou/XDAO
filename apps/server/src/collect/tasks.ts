import type { SourceKind, TaskKind } from '@xdao/shared';
import { pool } from '../db';

/** A task gives up after this many failed attempts. */
const MAX_ATTEMPTS = 3;

export interface ClaimedTask {
  id: number;
  kind: TaskKind;
  postIds: string[];
  source: { id: number; kind: SourceKind; value: string } | null;
  search: { candidateId: number; query: string } | null;
}

/** Whether anybody is there to do the work. Posts that come as files need no agents, and tasks for nobody only pile up. */
export async function hasAgents(nicheId: number): Promise<boolean> {
  const { rowCount } = await pool.query(`select 1 from accounts where niche_id = $1 and status = 'active' limit 1`, [nicheId]);
  return Boolean(rowCount);
}

/** How long a task may wait for an agent when there is none. */
const UNCLAIMED_HOURS = 6;

/** Closes tasks nobody will take. Once an account works again, the planner sets them anew. Returns how many. */
export async function retireUnclaimed(): Promise<number> {
  const res = await pool.query(
    `update collect_tasks t set status = 'failed', error = 'Снято: нет работающего аккаунта.', finished_at = t.created_at
      where t.status = 'queued' and t.created_at < now() - make_interval(hours => $1::int)
        and not exists (select 1 from accounts a where a.niche_id = t.niche_id and a.status = 'active')`,
    [UNCLAIMED_HOURS],
  );
  return res.rowCount ?? 0;
}

/** Queues a read of one source unless one is already queued or running. Returns true if a task was created. */
export async function enqueueSourceRead(sourceId: number): Promise<boolean> {
  const inserted = await pool.query(
    `insert into collect_tasks (niche_id, kind, source_id)
     select s.niche_id, 'read_source', s.id from sources s where s.id = $1
     on conflict (source_id) where kind = 'read_source' and status in ('queued', 'running') do nothing`,
    [sourceId],
  );
  await pool.query('update sources set last_planned_at = now() where id = $1', [sourceId]);
  return (inserted.rowCount ?? 0) > 0;
}

export async function enqueueRemeasure(nicheId: number, postIds: string[]): Promise<void> {
  if (postIds.length === 0) return;
  await pool.query(`insert into collect_tasks (niche_id, kind, post_ids) values ($1, 'remeasure', $2::text[])`, [
    nicheId,
    postIds,
  ]);
}

/** Queues a search on X for one hero unless one is already waiting. Returns true if a task was created. */
export async function enqueueSearch(nicheId: number, candidateId: number, query: string): Promise<boolean> {
  const inserted = await pool.query(
    `insert into collect_tasks (niche_id, kind, candidate_id, query)
     values ($1, 'search', $2, $3)
     on conflict (candidate_id) where kind = 'search' and status in ('queued', 'running') do nothing`,
    [nicheId, candidateId, query],
  );
  return (inserted.rowCount ?? 0) > 0;
}

/**
 * Hands the oldest queued task of the niche to an agent.
 * SKIP LOCKED lets several agents claim at once without waiting on each other
 * and without ever taking the same task.
 */
export async function claimTask(accountId: number, nicheId: number): Promise<ClaimedTask | null> {
  const { rows } = await pool.query<{
    id: string;
    kind: TaskKind;
    post_ids: string[];
    source_id: number | null;
    source_kind: SourceKind | null;
    source_value: string | null;
    candidate_id: number | null;
    query: string | null;
  }>(
    `with claimed as (
       update collect_tasks t
          set status = 'running', account_id = $1, started_at = now(), attempts = t.attempts + 1
        where t.id = (
          select q.id from collect_tasks q
           where q.status = 'queued' and q.niche_id = $2
           order by q.created_at
           for update skip locked
           limit 1)
       returning t.id, t.kind, t.post_ids, t.source_id, t.candidate_id, t.query
     )
     select c.id, c.kind, c.post_ids, c.source_id, s.kind as source_kind, s.value as source_value, c.candidate_id, c.query
       from claimed c
       left join sources s on s.id = c.source_id`,
    [accountId, nicheId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: Number(row.id),
    kind: row.kind,
    postIds: row.post_ids,
    source:
      row.source_id !== null && row.source_kind !== null && row.source_value !== null
        ? { id: row.source_id, kind: row.source_kind, value: row.source_value }
        : null,
    search: row.candidate_id !== null && row.query !== null ? { candidateId: row.candidate_id, query: row.query } : null,
  };
}

export async function completeTask(taskId: number, postsFound: number): Promise<void> {
  await pool.query(
    `update collect_tasks set status = 'done', posts_found = $2, error = null, finished_at = now() where id = $1`,
    [taskId, postsFound],
  );
}

/** Records a failure. The task goes back to the queue until it has failed MAX_ATTEMPTS times. */
export async function failTask(taskId: number, error: string): Promise<void> {
  await pool.query(
    `update collect_tasks
        set status      = case when attempts >= $3 then 'failed' else 'queued' end,
            finished_at = case when attempts >= $3 then now() end,
            account_id  = case when attempts >= $3 then account_id end,
            error       = $2
      where id = $1`,
    [taskId, error.slice(0, 500), MAX_ATTEMPTS],
  );
}

/** Returns a task to the queue without counting the attempt: the account stopped, the task is not at fault. */
export async function releaseTask(taskId: number): Promise<void> {
  await pool.query(
    `update collect_tasks
        set status = 'queued', account_id = null, started_at = null, attempts = greatest(attempts - 1, 0)
      where id = $1 and status = 'running'`,
    [taskId],
  );
}

/** Tasks left "running" by an agent that died go back to the queue. */
export async function requeueStaleTasks(): Promise<number> {
  const res = await pool.query(
    `update collect_tasks
        set status = 'queued', account_id = null, started_at = null
      where status = 'running' and started_at < now() - interval '15 minutes'`,
  );
  return res.rowCount ?? 0;
}

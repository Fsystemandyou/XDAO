import {
  validateSource,
  type AccountInfo,
  type AccountStatus,
  type AccountTask,
  type CollectOverview,
  type SourceKind,
  type SourceRow,
} from '@xdao/shared';
import { pool } from '../db';

function taskTarget(kind: AccountTask['kind'], sourceKind: SourceKind | null, value: string | null, posts: number, query: string | null): string {
  if (kind === 'remeasure') return `перемер постов: ${posts}`;
  if (kind === 'search') return `проверка героя в X: ${query ?? ''}`;
  if (sourceKind === 'account') return `@${value}`;
  if (sourceKind === 'list') return `список ${value}`;
  if (sourceKind === 'search') return `поиск: ${value}`;
  return 'источник удалён';
}

export async function loadOverview(nicheId: number): Promise<CollectOverview> {
  const accounts = await pool.query<{
    id: number;
    handle: string;
    status: AccountStatus;
    status_changed_at: Date;
    last_seen_at: Date | null;
    note: string | null;
    task_kind: AccountTask['kind'] | null;
    task_status: AccountTask['status'] | null;
    task_started_at: Date | null;
    posts_found: number | null;
    task_error: string | null;
    task_posts: number | null;
    source_kind: SourceKind | null;
    source_value: string | null;
    task_query: string | null;
  }>(
    `select a.id, a.handle, a.status, a.status_changed_at, a.last_seen_at, a.note,
            t.kind as task_kind, t.status as task_status, t.started_at as task_started_at,
            t.posts_found, t.error as task_error, cardinality(t.post_ids) as task_posts,
            s.kind as source_kind, s.value as source_value, t.query as task_query
       from accounts a
       left join lateral (
         select ct.* from collect_tasks ct
          where ct.account_id = a.id
          order by ct.started_at desc nulls last
          limit 1) t on true
       left join sources s on s.id = t.source_id
      where a.niche_id = $1
      order by a.handle`,
    [nicheId],
  );

  const sources = await pool.query<{
    id: number;
    kind: SourceKind;
    value: string;
    active: boolean;
    interval_minutes: number;
    last_planned_at: Date | null;
  }>(
    `select id, kind, value, active, interval_minutes, last_planned_at
       from sources where niche_id = $1 order by kind, value`,
    [nicheId],
  );

  const queue = await pool.query<{ queued: number; running: number; done24h: number; failed24h: number }>(
    `select count(*) filter (where status = 'queued')::int  as queued,
            count(*) filter (where status = 'running')::int as running,
            count(*) filter (where status = 'done'   and finished_at > now() - interval '24 hours')::int as done24h,
            count(*) filter (where status = 'failed' and finished_at > now() - interval '24 hours')::int as failed24h
       from collect_tasks where niche_id = $1`,
    [nicheId],
  );
  const posts = await pool.query<{ n: number }>(
    `select count(*)::int as n from x_posts
      where niche_id = $1 and first_seen_at > now() - interval '24 hours'`,
    [nicheId],
  );

  return {
    accounts: accounts.rows.map(
      (r): AccountInfo => ({
        id: r.id,
        handle: r.handle,
        status: r.status,
        statusChangedAt: r.status_changed_at.toISOString(),
        lastSeenAt: r.last_seen_at ? r.last_seen_at.toISOString() : null,
        note: r.note,
        lastTask:
          r.task_kind && r.task_status
            ? {
                kind: r.task_kind,
                status: r.task_status,
                startedAt: r.task_started_at ? r.task_started_at.toISOString() : null,
                postsFound: r.posts_found,
                error: r.task_error,
                target: taskTarget(r.task_kind, r.source_kind, r.source_value, r.task_posts ?? 0, r.task_query),
              }
            : null,
      }),
    ),
    sources: sources.rows.map(
      (r): SourceRow => ({
        id: r.id,
        kind: r.kind,
        value: r.value,
        active: r.active,
        intervalMinutes: r.interval_minutes,
        lastPlannedAt: r.last_planned_at ? r.last_planned_at.toISOString() : null,
      }),
    ),
    queue: queue.rows[0] ?? { queued: 0, running: 0, done24h: 0, failed24h: 0 },
    postsLast24h: posts.rows[0]?.n ?? 0,
  };
}

export type ActionResult = { ok: true } | { ok: false; status: number; error: string };

export async function addAccount(nicheId: number, rawHandle: string): Promise<ActionResult> {
  const checked = validateSource('account', rawHandle);
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };
  const res = await pool.query(
    `insert into accounts (niche_id, handle, status, note)
     values ($1, $2, 'logged_out', null)
     on conflict (handle) do nothing`,
    [nicheId, checked.value],
  );
  return (res.rowCount ?? 0) > 0
    ? { ok: true }
    : { ok: false, status: 409, error: 'Такой аккаунт уже добавлен.' };
}

/**
 * The operator's two buttons. Resume is allowed from "paused" and "limited"
 * (the operator has dealt with the problem); a logged-out account needs a login first.
 */
export async function setAccountPaused(accountId: number, paused: boolean): Promise<ActionResult> {
  if (paused) {
    const res = await pool.query(
      `update accounts set status = 'paused', status_changed_at = now()
        where id = $1 and status not in ('paused', 'suspended')`,
      [accountId],
    );
    return (res.rowCount ?? 0) > 0 ? { ok: true } : { ok: false, status: 409, error: 'Аккаунт уже на паузе или заблокирован X.' };
  }
  const res = await pool.query(
    `update accounts set status = 'active', status_changed_at = now(), note = null
      where id = $1 and status in ('paused', 'limited')`,
    [accountId],
  );
  return (res.rowCount ?? 0) > 0
    ? { ok: true }
    : { ok: false, status: 409, error: 'Возобновить можно аккаунт на паузе или после ограничения. Если нужен вход, сначала войдите.' };
}

export async function addSource(
  nicheId: number,
  kind: SourceKind,
  rawValue: string,
  intervalMinutes: number,
): Promise<ActionResult> {
  const checked = validateSource(kind, rawValue);
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };
  const res = await pool.query(
    `insert into sources (niche_id, kind, value, interval_minutes)
     values ($1, $2, $3, $4)
     on conflict (niche_id, kind, value) do nothing`,
    [nicheId, kind, checked.value, intervalMinutes],
  );
  return (res.rowCount ?? 0) > 0 ? { ok: true } : { ok: false, status: 409, error: 'Такой источник уже есть.' };
}

export async function setSourceActive(sourceId: number, active: boolean): Promise<ActionResult> {
  const res = await pool.query('update sources set active = $2 where id = $1', [sourceId, active]);
  return (res.rowCount ?? 0) > 0 ? { ok: true } : { ok: false, status: 404, error: 'Источник не найден.' };
}

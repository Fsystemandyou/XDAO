import { SENT_MARK } from '../offsite';
import {
  validateSource,
  type AccountInfo,
  type AccountStatus,
  type AccountTask,
  type CollectOverview,
  type SourceKind,
  type SourceRow,
} from '@xdao/shared';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isCopy } from '../backup';
import { videosOff, youtubeRestUntil } from '../clips/gate';
import { canWatch } from '../clips/watch';
import { config } from '../config';
import { pool } from '../db';
import { dispatcherWorks } from '../feed';
import { loadCollector, loadFiles } from './inbox';

function taskTarget(kind: AccountTask['kind'], sourceKind: SourceKind | null, value: string | null, posts: number, query: string | null): string {
  if (kind === 'remeasure') return `перемер постов: ${posts}`;
  if (kind === 'search') return `проверка героя в X: ${query ?? ''}`;
  if (sourceKind === 'account') return `@${value}`;
  if (sourceKind === 'list') return `список ${value}`;
  if (sourceKind === 'search') return `поиск: ${value}`;
  return 'источник удалён';
}

/** When the newest copy of the database was made here, and when it was last sent away. */
async function copies(): Promise<{ backupAt: string | null; offsiteAt: string | null }> {
  const at = (file: string) => stat(join(config.backupDir, file)).then((s) => s.mtime.toISOString(), () => null);
  const newest = (await readdir(config.backupDir).catch(() => [] as string[])).filter(isCopy).sort().at(-1);
  return { backupAt: newest ? await at(newest) : null, offsiteAt: config.backupGitUrl ? await at(SENT_MARK) : null };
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

  const age = await pool.query<{ fresh: number; old: number }>(
    `select count(*)::int as fresh,
            count(*) filter (where p.posted_at < p.first_seen_at - make_interval(hours => n.window_hours))::int as old
       from x_posts p join niches n on n.id = p.niche_id
      where p.niche_id = $1 and p.origin = 'feed' and p.text <> '' and p.first_seen_at > now() - interval '48 hours'`,
    [nicheId],
  );

  const waiting = await pool.query<{ n: number }>(
    `select count(*)::int as n from clips k join candidates c on c.id = k.candidate_id join threads t on t.id = c.thread_id
      where t.niche_id = $1 and k.verdict = 'ok' and k.file_state = 'error' and k.file_attempts < 3 and k.created_at > now() - interval '2 days'`,
    [nicheId],
  );
  // With one tool out of quota the next one answers: only a row of failures with no answer after it is trouble.
  const ai = await pool.query<{ answered_at: Date | null; failed: number }>(
    `with last as (select max(created_at) as at from llm_calls where status = 'ok')
     select last.at as answered_at, (select count(*)::int from llm_calls where status <> 'ok' and created_at > coalesce(last.at, '-infinity')) as failed from last`,
  );

  return {
    intake: { files: await loadFiles(8), collector: await loadCollector(nicheId), fresh48h: age.rows[0]?.fresh ?? 0, old48h: age.rows[0]?.old ?? 0 },
    state: { dispatcher: await dispatcherWorks(pool).catch(() => null), ...(await copies()), offsiteOn: config.backupGitUrl !== '', clipsWaiting: videosOff() ? 0 : (waiting.rows[0]?.n ?? 0), recordOnly: videosOff(), canWatch: canWatch(), youtubeKey: config.youtubeApiKey !== '', youtubeRestUntil: ((until) => (until === null ? null : new Date(until).toISOString()))(youtubeRestUntil()), ai: { answeredAt: ai.rows[0]?.answered_at?.toISOString() ?? null, failedSince: ai.rows[0]?.failed ?? 0 } },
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

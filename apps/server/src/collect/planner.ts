import { chunk, dueRemeasures, dueSources, type MeasuredPost, type SourceInfo, type SourceKind } from '@xdao/shared';
import { pool } from '../db';
import { enqueueRemeasure, enqueueSourceRead, hasAgents } from './tasks';

const REMEASURE_BATCH = 20;
/** Upper bound on waiting re-measure tasks, so they never crowd out source reads. */
const MAX_QUEUED_REMEASURES = 10;

export interface PlanResult {
  sourceReads: number;
  remeasureTasks: number;
}

/** Decides what the niche's agents should do next and queues it. Safe to call every minute. */
export async function planNiche(niche: { id: number; windowHours: number; minViews: number }): Promise<PlanResult> {
  const now = new Date();
  const result: PlanResult = { sourceReads: 0, remeasureTasks: 0 };
  if (!(await hasAgents(niche.id))) return result;

  const sources = await pool.query<{
    id: number;
    kind: SourceKind;
    value: string;
    active: boolean;
    interval_minutes: number;
    last_planned_at: Date | null;
    has_open_task: boolean;
  }>(
    `select s.id, s.kind, s.value, s.active, s.interval_minutes, s.last_planned_at,
            exists (select 1 from collect_tasks t
                     where t.source_id = s.id and t.kind = 'read_source'
                       and t.status in ('queued', 'running')) as has_open_task
       from sources s
      where s.niche_id = $1`,
    [niche.id],
  );
  const sourceInfos: SourceInfo[] = sources.rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    value: r.value,
    active: r.active,
    intervalMinutes: r.interval_minutes,
    lastPlannedAt: r.last_planned_at ? r.last_planned_at.toISOString() : null,
    hasOpenTask: r.has_open_task,
  }));
  for (const sourceId of dueSources(sourceInfos, now)) {
    if (await enqueueSourceRead(sourceId)) result.sourceReads++;
  }

  const waiting = await pool.query<{ n: number }>(
    `select count(*)::int as n from collect_tasks
      where niche_id = $1 and kind = 'remeasure' and status = 'queued'`,
    [niche.id],
  );
  const room = MAX_QUEUED_REMEASURES - (waiting.rows[0]?.n ?? 0);
  if (room <= 0) return result;

  // Posts inside the feed window that are not already part of an open re-measure task.
  const posts = await pool.query<{
    post_id: string;
    posted_at: Date;
    last_measured_at: Date | null;
    views: string | null;
    likes: string | null;
    tried_at: Date | null;
  }>(
    `select p.id as post_id, p.posted_at, l.measured_at as last_measured_at, l.views,
            coalesce(p.feed_likes, l.likes) as likes, p.views_tried_at as tried_at
       from x_posts p
       left join lateral (
         select m.measured_at, m.views, m.likes from post_metrics m
          where m.post_id = p.id order by m.measured_at desc limit 1) l on true
      where p.niche_id = $1
        and p.origin = 'feed'
        and p.posted_at >= now() - make_interval(hours => $2::int)
        and p.views_misses < 3
        and not exists (
          select 1 from collect_tasks t
           where t.kind = 'remeasure' and t.status in ('queued', 'running')
             and p.id = any (t.post_ids))`,
    [niche.id, niche.windowHours],
  );
  const measured: MeasuredPost[] = posts.rows.map((r) => ({
    postId: r.post_id,
    postedAt: r.posted_at.toISOString(),
    lastMeasuredAt: r.last_measured_at ? r.last_measured_at.toISOString() : null,
    views: r.views === null ? null : Number(r.views),
    likes: r.likes === null ? null : Number(r.likes),
    lastTriedAt: r.tried_at ? r.tried_at.toISOString() : null,
  }));

  const due = dueRemeasures(measured, now, {
    windowHours: niche.windowHours,
    minViews: niche.minViews,
    remeasureBatch: REMEASURE_BATCH,
  });
  for (const batch of chunk(due, REMEASURE_BATCH).slice(0, room)) {
    await enqueueRemeasure(niche.id, batch);
    // Remember the attempt: a page that gives no views back must wait its turn like any other.
    await pool.query('update x_posts set views_tried_at = now() where id = any ($1::text[])', [batch]);
    result.remeasureTasks++;
  }
  return result;
}

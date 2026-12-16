import type { Analytics, ThreadStatus } from '@xdao/shared';
import { pool } from './db';

/** Numbers for the analytics tab. Plain counting over what is already stored. */
export async function loadAnalytics(niche: { id: number; windowHours: number; minViews: number }): Promise<Analytics> {
  const categories = await pool.query<{ name: string; posts: number; hits: number; hit_views: string }>(
    `with latest as (
       select distinct on (post_id) post_id, views from post_metrics order by post_id, measured_at desc
     )
     select coalesce(c.name, 'без категории') as name,
            count(*)::int as posts,
            count(*) filter (where l.views >= $3::bigint)::int as hits,
            coalesce(sum(l.views) filter (where l.views >= $3::bigint), 0) as hit_views
       from x_posts p
       left join latest l on l.post_id = p.id
       left join categories c on c.id = p.category_id
      where p.niche_id = $1 and p.origin = 'feed'
        and p.posted_at >= now() - make_interval(hours => $2::int)
      group by 1
      order by hits desc, posts desc`,
    [niche.id, niche.windowHours, niche.minViews],
  );

  const heroes = await pool.query<{ name: string; posts: number; best_views: string | null; fame_score: number | null }>(
    `with latest as (
       select distinct on (post_id) post_id, views from post_metrics order by post_id, measured_at desc
     )
     select h.name, count(*)::int as posts, max(l.views) as best_views, h.fame_score
       from x_posts p
       join heroes h on h.id = p.hero_id
       left join latest l on l.post_id = p.id
      where p.niche_id = $1 and p.posted_at >= now() - interval '30 days'
      group by h.id, h.name, h.fame_score
      order by posts desc, best_views desc nulls last
      limit 15`,
    [niche.id],
  );

  const threads = await pool.query<{ status: ThreadStatus; count: number }>(
    `select status, count(*)::int as count from threads
      where niche_id = $1 and created_at >= now() - interval '30 days'
      group by status order by count desc`,
    [niche.id],
  );

  const candidates = await pool.query<{ status: string; reject_reason: string | null; clip_state: string; count: number }>(
    `select c.status, c.reject_reason, c.clip_state, count(*)::int as count
       from candidates c
       join threads t on t.id = c.thread_id
      where t.niche_id = $1 and t.created_at >= now() - interval '30 days'
      group by c.status, c.reject_reason, c.clip_state`,
    [niche.id],
  );
  const totals = { accepted: 0, rejected: 0, manual: 0 };
  const clips = { found: 0, none: 0, error: 0, pending: 0 };
  const reasons = new Map<string, number>();
  for (const row of candidates.rows) {
    if (row.status === 'accepted') {
      totals.accepted += row.count;
      if (row.clip_state in clips) clips[row.clip_state as keyof typeof clips] += row.count;
    } else if (row.status === 'rejected' || row.status === 'manual') {
      totals[row.status] += row.count;
      const reason = row.reject_reason ?? 'не указана';
      reasons.set(reason, (reasons.get(reason) ?? 0) + row.count);
    }
  }

  // Model calls are not tied to a niche: the tools are shared.
  const llm = await pool.query<{ provider: string; ok: number; quota: number; error: number }>(
    `select provider,
            count(*) filter (where status = 'ok')::int    as ok,
            count(*) filter (where status = 'quota')::int as quota,
            count(*) filter (where status not in ('ok', 'quota'))::int as error
       from llm_calls
      where created_at >= now() - interval '7 days'
      group by provider order by provider`,
  );

  const days = await pool.query<{ day: string; posts: number; measurements: number }>(
    `select to_char(d.day, 'YYYY-MM-DD') as day,
            (select count(*)::int from x_posts p
              where p.niche_id = $1 and p.first_seen_at >= d.day and p.first_seen_at < d.day + interval '1 day') as posts,
            (select count(*)::int from post_metrics m join x_posts p on p.id = m.post_id
              where p.niche_id = $1 and m.measured_at >= d.day and m.measured_at < d.day + interval '1 day') as measurements
       from generate_series(date_trunc('day', now()) - interval '6 days', date_trunc('day', now()), interval '1 day') as d(day)
      order by d.day desc`,
    [niche.id],
  );

  return {
    windowHours: niche.windowHours,
    minViews: niche.minViews,
    categories: categories.rows.map((r) => ({ name: r.name, posts: r.posts, hits: r.hits, hitViews: Number(r.hit_views) })),
    heroes: heroes.rows.map((r) => ({ name: r.name, posts: r.posts, bestViews: r.best_views === null ? null : Number(r.best_views), fame: r.fame_score })),
    threads: threads.rows,
    candidates: { ...totals, reasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count) },
    clips,
    llm: llm.rows,
    days: days.rows,
  };
}

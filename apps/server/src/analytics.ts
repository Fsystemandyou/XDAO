import { POST_STYLES, type Analytics, type ThreadStatus } from '@xdao/shared';
import { loadFiles } from './collect/inbox';
import { config } from './config';
import { pool } from './db';
import { PURPOSE_NAMES } from './llm/purposes';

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

  // A hit is counted by the feed's own rule: the threshold was passed while the post was inside the window.
  const authors = await pool.query<{ handle: string; posts: number; hits: number; best_views: string }>(
    `select x.handle, count(*)::int as posts, count(*) filter (where x.hit)::int as hits, max(x.best) as best_views
       from (select p.author_handle as handle, max(m.views) as best,
                    bool_or(m.views >= $3::bigint and m.measured_at <= p.posted_at + make_interval(hours => $2::int)) as hit
               from x_posts p join post_metrics m on m.post_id = p.id
              where p.niche_id = $1 and p.origin = 'feed' and p.posted_at >= now() - interval '30 days'
              group by p.id) x
      group by x.handle
      order by hits desc, count(*) filter (where x.hit)::float / count(*) desc, best_views desc
      limit 40`,
    [niche.id, niche.windowHours, niche.minViews],
  );

  const own = await pool.query<{ name: string; plot: string | null; posted_at: Date; url: string; views: string | null }>(
    `select c.name, a.plot, p.posted_at, p.url, (select m.views from post_metrics m where m.post_id = p.id order by m.measured_at desc limit 1) as views
       from candidates c
       join threads t on t.id = c.thread_id
       join x_posts p on p.id = c.posted_post_id
       left join plot_analyses a on a.thread_id = t.id
      where t.niche_id = $1
      order by p.posted_at desc limit 50`,
    [niche.id],
  );

  const worked = await pool.query<{ by: 'topic' | 'style' | 'clip'; name: string; posts: number; usual: number; best: string }>(
    `with ours as (
       select l.views, coalesce(g.name, 'без категории') as topic, j.style,
              exists (select 1 from clips k where k.candidate_id = c.id and k.verdict = 'ok' and k.file_state = 'ready') as clip
         from candidates c
         join threads t on t.id = c.thread_id
         cross join lateral (select views from post_metrics m where m.post_id = c.posted_post_id order by m.measured_at desc limit 1) l
         left join x_posts s on s.id = t.source_post_id
         left join categories g on g.id = s.category_id
         left join lateral (select style from post_jobs where candidate_id = c.id and kind = 'write' and state = 'done' and finished_at <= c.posted_at order by id desc limit 1) j on true
        where t.niche_id = $1 and c.posted_post_id is not null
     )
     select v.by, v.name, count(*)::int as posts, percentile_cont(0.5) within group (order by o.views) as usual, max(o.views) as best
       from ours o
       cross join lateral (values ('topic', o.topic), ('style', coalesce(o.style, '?')), ('clip', case when o.clip then 'yes' else 'no' end)) as v(by, name)
      group by v.by, v.name
      order by v.by desc, usual desc`,
    [niche.id],
  );

  const hours = await pool.query<{ from: number; posts: number; hits: number }>(
    `select (floor(extract(hour from x.posted_at at time zone $4) / 3) * 3)::int as "from", count(*)::int as posts, (count(*) filter (where x.hit))::int as hits
       from (select p.posted_at, bool_or(m.views >= $3::bigint and m.measured_at <= p.posted_at + make_interval(hours => $2::int)) as hit
               from x_posts p join post_metrics m on m.post_id = p.id
              where p.niche_id = $1 and p.origin = 'feed' and p.posted_at >= now() - interval '30 days' and p.text !~ '^RT @'
              group by p.id) x
      group by 1 order by 1`,
    [niche.id, niche.windowHours, niche.minViews, config.reportTimeZone],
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

  const spend = await pool.query<{ purpose: string; calls: number; tokens: string; usd: string; today: string; since: Date }>(
    `select purpose, count(*)::int as calls, sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)) as tokens, sum(cost_usd) as usd,
            coalesce(sum(cost_usd) filter (where created_at >= now() - interval '24 hours'), 0) as today, min(created_at) as since
       from llm_calls
      where created_at >= now() - interval '7 days' and cost_usd is not null
      group by purpose order by usd desc`,
  );
  const total = (pick: (r: (typeof spend.rows)[number]) => string) => spend.rows.reduce((sum, r) => sum + Number(pick(r)), 0);

  const days = await pool.query<{ day: string; posts: number; measurements: number }>(
    `select to_char(d.day, 'YYYY-MM-DD') as day,
            (select count(*)::int from x_posts p
              where p.niche_id = $1 and p.first_seen_at >= d.day at time zone $2 and p.first_seen_at < (d.day + interval '1 day') at time zone $2) as posts,
            (select count(*)::int from post_metrics m join x_posts p on p.id = m.post_id
              where p.niche_id = $1 and m.measured_at >= d.day at time zone $2 and m.measured_at < (d.day + interval '1 day') at time zone $2) as measurements
       -- The team's days, not the server's: it may stand on another continent.
       from generate_series(date_trunc('day', now() at time zone $2) - interval '6 days', date_trunc('day', now() at time zone $2), interval '1 day') as d(day)
      order by d.day desc`,
    [niche.id, config.reportTimeZone],
  );

  return {
    windowHours: niche.windowHours,
    minViews: niche.minViews,
    categories: categories.rows.map((r) => ({ name: r.name, posts: r.posts, hits: r.hits, hitViews: Number(r.hit_views) })),
    authors: authors.rows.map((r) => ({ handle: r.handle, posts: r.posts, hits: r.hits, bestViews: Number(r.best_views) })),
    files: await loadFiles(20),
    own: own.rows.map((r) => ({ name: r.name, plot: r.plot, postedAt: r.posted_at.toISOString(), url: r.url, views: r.views === null ? null : Number(r.views) })),
    worked: worked.rows.map((r) => ({ by: r.by, name: r.by === 'style' ? (POST_STYLES.find((s) => s.id === r.name)?.name ?? 'не из панели') : r.by === 'clip' ? (r.name === 'yes' ? 'с клипом' : 'без клипа') : r.name, posts: r.posts, usual: Math.round(Number(r.usual)), best: Number(r.best) })),
    hours: hours.rows,
    heroes: heroes.rows.map((r) => ({ name: r.name, posts: r.posts, bestViews: r.best_views === null ? null : Number(r.best_views), fame: r.fame_score })),
    threads: threads.rows,
    candidates: { ...totals, reasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count) },
    clips,
    llm: llm.rows,
    spend: {
      todayUsd: total((r) => r.today),
      weekUsd: total((r) => r.usd),
      since: spend.rows.length > 0 ? new Date(Math.min(...spend.rows.map((r) => r.since.getTime()))).toISOString() : null,
      purposes: spend.rows.map((r) => ({ name: PURPOSE_NAMES[r.purpose] ?? r.purpose, calls: r.calls, tokens: Number(r.tokens), costUsd: Number(r.usd) })),
    },
    days: days.rows,
  };
}

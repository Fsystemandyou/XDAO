import { CLIP_HEROES, xCheckState, type PostJob,
  type Remark,
  type ThreadCandidate, type ThreadDetail, type ThreadMode, type ThreadStatus, type ThreadSummary } from '@xdao/shared';
import { videosOff, youtubeRestUntil } from '../clips/gate';
import { canWatch, type Watched } from '../clips/watch';
import { ASKED } from '../clips/watching';
import { pool } from '../db';

export type CandidateRow = {
  id: number;
  thread_id: number;
  /** The plot of the hero's thread. */
  plot: string | null;
  created_at: Date;
  posted_at: Date | null;
  written_at: Date | null;
  hidden_at: Date | null;
  name: string;
  story: string;
  year_public: number | null;
  counterpart: string | null;
  round: number;
  period: string | null;
  status: ThreadCandidate['status'];
  reject_reason: string | null;
  fame_score: string | null;
  descriptor: string | null;
  birth_year: number | null;
  image_url: string | null;
  has_wiki: boolean | null;
  niche_posts: number;
  sources: { url: string; title: string | null }[];
  clip_state: ThreadCandidate['clipState'];
  clip_waiting: boolean;
  clip_note: string | null;
  found_videos: Omit<ThreadCandidate['videos'][number], 'moment' | 'unfit'>[] | null;
  /** What the model that watches videos said of each, by the video's id. */
  watched: Record<string, Watched>;
  watching: ThreadCandidate['watching'];
  watch_note: string | null;
  /** Videos that were opened: "closed" = they were not given to this server, which says nothing against them. */
  tried_videos: { youtubeId: string; title: string | null; channel: string | null; closed: boolean }[];
  clip: ThreadCandidate['clip'];
  x_checked_at: Date | null;
  mentions: ThreadCandidate['xCheck']['posts'];
  post_text: string | null;
  post_remarks: Remark[];
  post_checked: boolean;
  has_facts: boolean;
  can_undo: boolean;
  job: PostJob | null;
  youtube_max: string | null;
  x_best: string | null;
  pageviews_12m: string | null;
  month_posts: ThreadCandidate['monthPosts'];
  elsewhere: ThreadCandidate['elsewhere'];
};

/** Heroes with everything the panel shows about them. `where` and `order` are code, never user input. */
export async function queryCandidates(where: string, order: string, params: unknown[]): Promise<CandidateRow[]> {
  const { rows } = await pool.query<CandidateRow>(
    `select c.id, c.thread_id, a.plot, c.created_at, c.posted_at, c.written_at, c.hidden_at,
            c.name, c.story, c.year_public, c.counterpart, c.round, c.period, c.status, c.reject_reason, c.fame_score,
            h.descriptor, h.birth_year, h.image_url, h.has_wiki, c.clip_state, c.clip_note,
            c.found_videos->'videos' as found_videos, c.watched, c.watch_note,
            case when c.watch_started_at > now() - interval '20 minutes' and c.watch_started_at > coalesce(c.watch_done_at, '-infinity') then 'now' when ${ASKED} then 'queued' end as watching,
            coalesce((select jsonb_agg(jsonb_build_object('youtubeId', k.youtube_id, 'title', k.title, 'channel', k.channel,
                                                          'closed', coalesce(k.reason, '') like 'Ролик не открылся%'
                                                                    or (coalesce(k.reason, '') like 'Заменён другим%' and k.file_state <> 'ready')) order by k.id)
                        from clips k where k.candidate_id = c.id and k.youtube_id not like 'file:%'), '[]'::jsonb) as tried_videos,
            (c.clip_state = 'pending' and (c.clip_started_at > now() - interval '1 hour' or t.status in ('searching', 'clipping')
              and (select count(*) from candidates b
                    where b.thread_id = c.thread_id and b.status = 'accepted'
                      and (coalesce(b.fame_score, -1), -b.id) > (coalesce(c.fame_score, -1), -c.id)) < ${CLIP_HEROES})) is true as clip_waiting,
            c.x_checked_at, c.post_text,
            c.post_remarks, c.post_checked, (c.dossier is not null) as has_facts, (c.post_prev is not null) as can_undo, c.youtube_max, h.pageviews_12m,
            -- The last request, while it is open or when it failed.
            (select case when j.state in ('queued', 'running', 'error')
                         then jsonb_build_object('kind', j.kind, 'state', j.state, 'step', j.step,
                                                 'startedAt', coalesce(j.started_at, j.created_at), 'error', j.error) end
               from post_jobs j where j.candidate_id = c.id order by j.id desc limit 1) as job,
            greatest(
              (select max(m.views) from x_mentions m where m.candidate_id = c.id and m.posted_at > now() - interval '21 days'),
              (select max(pm.views) from x_posts p join post_metrics pm on pm.post_id = p.id
                where p.hero_id = c.hero_id and p.posted_at > now() - interval '21 days')) as x_best,
            coalesce((select jsonb_agg(jsonb_build_object('url', b.url, 'author', b.author_handle, 'views', b.views) order by b.views desc nulls last)
                        from (select p.url, p.author_handle, (select max(pm.views) from post_metrics pm where pm.post_id = p.id) as views
                                from x_posts p
                               where p.hero_id = c.hero_id and p.niche_id = t.niche_id and p.posted_at > now() - interval '30 days'
                               order by 3 desc nulls last limit 5) b), '[]'::jsonb) as month_posts,
            coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'threadId', o.thread_id, 'text', o.post_text is not null, 'posted', o.posted_at is not null,
                                                          'clip', exists (select 1 from clips ok where ok.candidate_id = o.id and ok.verdict = 'ok' and ok.file_state = 'ready')) order by o.id desc)
                        from candidates o join threads ot on ot.id = o.thread_id
                       where o.hero_id = c.hero_id and o.thread_id <> c.thread_id and o.status = 'accepted' and ot.niche_id = t.niche_id), '[]'::jsonb) as elsewhere,
            (select jsonb_build_object('youtubeId', k.youtube_id, 'title', k.title, 'channel', k.channel,
                                       'startS', k.start_s, 'endS', k.end_s, 'speaker', k.speaker, 'quote', k.quote,
                                       'showsAction', k.shows_action, 'seenNote', k.seen_note,
                                       'file', jsonb_build_object('clipId', k.id, 'state', k.file_state, 'note', k.file_note, 'retrying', (k.file_state = 'error' and k.file_attempts < 3 and k.created_at > now() - interval '2 days'), 'bytes', k.file_bytes,
                                                                  'durationS', k.duration_s, 'width', k.width, 'height', k.height, 'style', k.style,
                                                                  'cleanWidth', coalesce(k.clean_width, k.width), 'cleanHeight', coalesce(k.clean_height, k.height)))
               from clips k where k.candidate_id = c.id and k.verdict = 'ok' order by (k.file_state = 'ready') desc, k.id limit 1) as clip,
            (select count(*)::int from x_posts p
              where p.hero_id = c.hero_id and p.niche_id = t.niche_id) as niche_posts,
            coalesce((select jsonb_agg(jsonb_build_object('url', m.url, 'authorHandle', m.author_handle, 'text', left(m.text, 280),
                                                          'postedAt', m.posted_at, 'views', m.views, 'sameStory', m.same_story,
                                                          'own', exists (select 1 from own_accounts oa where lower(oa.handle) = lower(m.author_handle) and oa.removed_at is null))
                                       order by m.same_story desc nulls last, m.views desc nulls last, m.post_id)
                        from x_mentions m
                       where m.candidate_id = c.id
                         and m.posted_at > now() - make_interval(days => n.repeat_window_days)), '[]'::jsonb) as mentions,
            coalesce((select jsonb_agg(jsonb_build_object('url', s.url, 'title', s.title) order by s.id)
                        from candidate_sources s where s.candidate_id = c.id), '[]'::jsonb) as sources
       from candidates c
       join threads t on t.id = c.thread_id
       join niches n on n.id = t.niche_id
       left join plot_analyses a on a.thread_id = t.id
       left join heroes h on h.id = c.hero_id
      where ${where}
      order by ${order}`,
    params,
  );
  return rows;
}

/** The picked videos without those that were opened and did not fit (or are the clip itself), and those that would not open. */
export function openVideos(found: CandidateRow['found_videos'], tried: CandidateRow['tried_videos'], watched: CandidateRow['watched'] = {}): ThreadCandidate['videos'] {
  const judged = new Set(tried.filter((t) => !t.closed).map((t) => t.youtubeId));
  const out = new Map<string, ThreadCandidate['videos'][number]>();
  for (const v of [...(found ?? []), ...tried.filter((t) => t.closed)]) {
    const seen = watched[v.youtubeId];
    if ((judged.has(v.youtubeId) && !seen?.moment) || out.has(v.youtubeId)) continue;
    const f = v as Partial<ThreadCandidate['videos'][number]>;
    out.set(v.youtubeId, { youtubeId: v.youtubeId, title: v.title, channel: f.channel ?? null, durationS: f.durationS ?? null, views: f.views ?? null, why: f.why ?? null, moment: seen?.moment ? { startS: seen.moment.startS, endS: seen.moment.endS, quote: seen.moment.quote, reason: seen.moment.reason } : null, unfit: seen && !seen.moment ? seen.note : null });
  }
  // A known stretch is what the operator came for; a video without one goes last.
  const rank = (v: ThreadCandidate['videos'][number]) => (v.moment ? 0 : v.unfit ? 2 : 1);
  return [...out.values()].sort((a, b) => rank(a) - rank(b)).slice(0, 6);
}

export function toCandidate(c: CandidateRow): ThreadCandidate {
  const rest = c.clip_state === 'pending' ? youtubeRestUntil() : null;
  return {
    id: c.id,
    name: c.name,
    story: c.story,
    yearPublic: c.year_public,
    counterpart: c.counterpart,
    round: c.round,
    period: c.period,
    status: c.status,
    rejectReason: c.reject_reason,
    fame: c.fame_score === null ? null : Number(c.fame_score),
    descriptor: c.descriptor,
    birthYear: c.birth_year,
    imageUrl: c.image_url,
    hasWiki: c.has_wiki ?? false,
    /** How many times the niche already posted about this hero. */
    nichePosts: c.niche_posts,
    sources: c.sources,
    clipState: c.clip_state,
    // With videos switched off nobody looks for a clip but the operator: he need not wait to write.
    clipWaiting: c.clip_waiting && !videosOff(),
    recordOnly: videosOff(),
    canWatch: canWatch(),
    watching: canWatch() ? c.watching : null,
    watchNote: c.watch_note,
    clipNote: c.clip_note,
    clipRestUntil: rest === null ? null : new Date(rest).toISOString(),
    videos: openVideos(c.found_videos, c.tried_videos, c.watched),
    clip: c.clip,
    xCheck: {
      state: xCheckState({
        checkedAt: c.x_checked_at?.toISOString() ?? null,
        same: c.mentions.filter((m) => m.sameStory === true).length,
        unsorted: c.mentions.filter((m) => m.sameStory === null).length,
      }),
      checkedAt: c.x_checked_at?.toISOString() ?? null,
      posts: c.mentions,
    },
    postText: c.post_text,
    remarks: c.post_remarks,
    hasFacts: c.has_facts,
    checked: c.post_checked,
    canUndo: c.can_undo,
    job: c.job,
    figures: {
      youtubeMax: c.youtube_max === null ? null : Number(c.youtube_max),
      xBest21d: c.x_best === null ? null : Number(c.x_best),
      wikiPerDay: c.pageviews_12m === null || Number(c.pageviews_12m) === 0 ? null : Math.round(Number(c.pageviews_12m) / 365),
    },
    monthPosts: c.month_posts,
    elsewhere: c.elsewhere,
    postedAt: c.posted_at?.toISOString() ?? null,
  };
}

/** Everything known about one thread: its state, the plot analysis and every candidate with the verdict. */
export async function loadThread(threadId: number): Promise<ThreadDetail | null> {
  const thread = await pool.query<{
    id: number;
    status: ThreadStatus;
    mode: ThreadMode;
    round: number;
    error: string | null;
    source_post_id: string | null;
    source_url: string | null;
    started_at: Date | null;
    deadline_at: Date | null;
    finished_at: Date | null;
    plot: string | null;
    shock_type: string | null;
    antagonist: string | null;
    hero_role: string | null;
    must_have: string[] | null;
    searched: string[];
    spent: string | null;
  }>(
    `select t.id, t.status, t.mode, t.round, t.error, t.source_post_id, t.source_url,
            t.started_at, t.deadline_at, t.finished_at, t.searched,
            (select sum(l.cost_usd) from llm_calls l where l.thread_id = t.id) as spent,
            a.plot, a.shock_type, a.antagonist, a.hero_role, a.must_have
       from threads t
       left join plot_analyses a on a.thread_id = t.id
      where t.id = $1`,
    [threadId],
  );
  const t = thread.rows[0];
  if (!t) return null;

  const candidates = await queryCandidates(
    'c.thread_id = $1',
    "(c.status = 'accepted') desc, c.fame_score desc nulls last, c.id",
    [threadId],
  );

  const rest = youtubeRestUntil();
  return {
    id: t.id,
    status: t.status,
    mode: t.mode,
    round: t.round,
    error: t.error,
    sourcePostId: t.source_post_id,
    sourceUrl: t.source_url,
    startedAt: t.started_at?.toISOString() ?? null,
    deadlineAt: t.deadline_at?.toISOString() ?? null,
    finishedAt: t.finished_at?.toISOString() ?? null,
    plot: t.plot ? { plot: t.plot, shockType: t.shock_type, antagonist: t.antagonist, heroRole: t.hero_role, mustHave: t.must_have ?? [] } : null,
    searched: t.searched,
    spentUsd: t.spent === null ? null : Number(t.spent),
    youtubeRestUntil: rest === null ? null : new Date(rest).toISOString(),
    // While YouTube refuses, nothing is being looked for: the operator need not wait for a clip to write.
    candidates: candidates.map(toCandidate).map((c) => (rest === null ? c : { ...c, clipWaiting: false })),
  };
}

/** The niche's latest threads, newest first. */
export async function listThreads(nicheId: number): Promise<ThreadSummary[]> {
  const { rows } = await pool.query<{
    id: number;
    status: ThreadStatus;
    mode: ThreadMode;
    round: number;
    error: string | null;
    created_at: Date;
    deadline_at: Date | null;
    plot: string | null;
    hero_name: string | null;
    source_text: string | null;
    found: number;
    accepted: number;
  }>(
    `select t.id, t.status, t.mode, t.round, t.error, t.created_at, t.deadline_at,
            a.plot, h.name as hero_name, case when length(p.text) > 200 then regexp_replace(left(p.text, 200), '\\s+\\S*$', '') || '…' else p.text end as source_text,
            (select count(*)::int from candidates c where c.thread_id = t.id) as found,
            (select count(*)::int from candidates c where c.thread_id = t.id and c.status = 'accepted') as accepted
       from threads t
       left join plot_analyses a on a.thread_id = t.id
       left join x_posts p on p.id = t.source_post_id
       left join heroes h on h.id = p.hero_id
      where t.niche_id = $1
      order by t.created_at desc, t.id desc
      limit 50`,
    [nicheId],
  );
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    mode: r.mode,
    round: r.round,
    error: r.error,
    createdAt: r.created_at.toISOString(),
    deadlineAt: r.deadline_at ? r.deadline_at.toISOString() : null,
    plot: r.plot,
    heroName: r.hero_name,
    sourceText: r.source_text,
    found: r.found,
    accepted: r.accepted,
  }));
}

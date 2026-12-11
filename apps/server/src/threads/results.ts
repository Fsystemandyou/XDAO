import { xCheckState, type ThreadCandidate, type ThreadDetail, type ThreadMode, type ThreadStatus, type ThreadSummary } from '@xdao/shared';
import { pool } from '../db';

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
  }>(
    `select t.id, t.status, t.mode, t.round, t.error, t.source_post_id, t.source_url,
            t.started_at, t.deadline_at, t.finished_at,
            a.plot, a.shock_type, a.antagonist, a.hero_role, a.must_have
       from threads t
       left join plot_analyses a on a.thread_id = t.id
      where t.id = $1`,
    [threadId],
  );
  const t = thread.rows[0];
  if (!t) return null;

  const candidates = await pool.query<{
    id: number;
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
    clip_note: string | null;
    clip: ThreadCandidate['clip'];
    x_checked_at: Date | null;
    mentions: ThreadCandidate['xCheck']['posts'];
    post_text: string | null;
  }>(
    `select c.id, c.name, c.story, c.year_public, c.counterpart, c.round, c.period, c.status, c.reject_reason, c.fame_score,
            h.descriptor, h.birth_year, h.image_url, h.has_wiki, c.clip_state, c.clip_note, c.x_checked_at, c.post_text,
            (select jsonb_build_object('youtubeId', k.youtube_id, 'title', k.title, 'channel', k.channel,
                                       'startS', k.start_s, 'endS', k.end_s, 'speaker', k.speaker, 'quote', k.quote,
                                       'file', jsonb_build_object('clipId', k.id, 'state', k.file_state, 'note', k.file_note, 'bytes', k.file_bytes,
                                                                  'durationS', k.duration_s, 'width', k.width, 'height', k.height))
               from clips k where k.candidate_id = c.id and k.verdict = 'ok' order by k.id limit 1) as clip,
            (select count(*)::int from x_posts p
              where p.hero_id = c.hero_id and p.niche_id = t.niche_id) as niche_posts,
            coalesce((select jsonb_agg(jsonb_build_object('url', m.url, 'authorHandle', m.author_handle, 'text', left(m.text, 280),
                                                          'postedAt', m.posted_at, 'views', m.views, 'sameStory', m.same_story)
                                       order by m.same_story desc nulls last, m.views desc nulls last, m.post_id)
                        from x_mentions m
                       where m.candidate_id = c.id
                         and m.posted_at > now() - make_interval(days => n.repeat_window_days)), '[]'::jsonb) as mentions,
            coalesce((select jsonb_agg(jsonb_build_object('url', s.url, 'title', s.title) order by s.id)
                        from candidate_sources s where s.candidate_id = c.id), '[]'::jsonb) as sources
       from candidates c
       join threads t on t.id = c.thread_id
       join niches n on n.id = t.niche_id
       left join heroes h on h.id = c.hero_id
      where c.thread_id = $1
      order by (c.status = 'accepted') desc, c.fame_score desc nulls last, c.id`,
    [threadId],
  );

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
    candidates: candidates.rows.map((c) => ({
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
      clipNote: c.clip_note,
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
    })),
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
            a.plot, h.name as hero_name, left(p.text, 200) as source_text,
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

/**
 * "Has anyone on X already posted this story?" for the accepted heroes of threads.
 *   planXChecks   - queues a search on X per hero, and again every few hours
 *   recordSearch  - an agent hands in what the search page showed
 *   judgeMentions - a model says which of the found posts tell the same story
 */
import { buildSameStoryPrompt, buildXQuery, parseSameStory, pickMentions, sameStorySchema, xCheckDue, type RawPost } from '@xdao/shared';
import { config } from '../config';
import { pool, withTransaction } from '../db';
import { generateJson, QuotaError } from '../llm';
import { enqueueSearch, hasAgents } from './tasks';

/** Searches waiting at once, so they never crowd out reading the sources. */
const MAX_QUEUED_SEARCHES = 5;

export async function planXChecks(nicheId: number, now = new Date()): Promise<number> {
  if (!(await hasAgents(nicheId))) return 0;
  const waiting = await pool.query<{ n: number }>(
    `select count(*)::int as n from collect_tasks where niche_id = $1 and kind = 'search' and status = 'queued'`,
    [nicheId],
  );
  let room = MAX_QUEUED_SEARCHES - (waiting.rows[0]?.n ?? 0);
  if (room <= 0) return 0;

  const { rows } = await pool.query<{
    id: number;
    name: string;
    thread_created_at: Date;
    repeat_window_days: number;
    last_task_at: Date | null;
  }>(
    `select c.id, c.name, t.created_at as thread_created_at, n.repeat_window_days,
            (select max(k.created_at) from collect_tasks k where k.candidate_id = c.id) as last_task_at
       from candidates c
       join threads t on t.id = c.thread_id
       join niches n on n.id = t.niche_id
      where t.niche_id = $1
        and c.status = 'accepted'
        and c.posted_at is null and c.hidden_at is null
        and t.status <> 'failed'
        and t.created_at > now() - make_interval(days => $2::int)
      order by 5 nulls first, c.id`,
    [nicheId, config.xCheckForDays],
  );

  let queued = 0;
  for (const row of rows) {
    if (room <= 0) break;
    const due = xCheckDue(
      { lastTaskAt: row.last_task_at?.toISOString() ?? null, threadCreatedAt: row.thread_created_at.toISOString() },
      now,
      { everyHours: config.xCheckEveryHours, forDays: config.xCheckForDays },
    );
    if (!due) continue;
    const since = new Date(now.getTime() - row.repeat_window_days * 86_400_000);
    if (await enqueueSearch(nicheId, row.id, buildXQuery(row.name, since))) {
      queued++;
      room--;
    }
  }
  return queued;
}

/** Stores the posts that name the hero and marks the hero as checked. Returns how many posts were kept. */
export async function recordSearch(candidateId: number, posts: RawPost[]): Promise<number> {
  const found = await pool.query<{ name: string; repeat_window_days: number; source_post_id: string | null }>(
    `select c.name, n.repeat_window_days, t.source_post_id
       from candidates c
       join threads t on t.id = c.thread_id
       join niches n on n.id = t.niche_id
      where c.id = $1`,
    [candidateId],
  );
  const hero = found.rows[0];
  if (!hero) return 0;

  const since = new Date(Date.now() - hero.repeat_window_days * 86_400_000);
  // The post the thread started from is not "somebody else already posted it".
  const kept = pickMentions(posts, hero.name, since).filter((p) => p.id !== hero.source_post_id);

  await withTransaction(async (client) => {
    for (const p of kept) {
      await client.query(
        `insert into x_mentions (candidate_id, post_id, author_handle, url, text, posted_at, views)
         values ($1, $2, $3, $4, $5, $6, $7::bigint)
         on conflict (candidate_id, post_id) do update
            set views = coalesce(excluded.views, x_mentions.views), last_seen_at = now()`,
        [candidateId, p.id, p.authorHandle, p.url, p.text, p.postedAt, p.views],
      );
    }
    await client.query('update candidates set x_checked_at = now() where id = $1', [candidateId]);
  });
  return kept.length;
}

const HEROES_PER_CALL = 3;
const MAX_JUDGE_ATTEMPTS = 2;

/** Asks a model which of the not yet judged posts tell the hero's story. */
export async function judgeMentions(): Promise<{ judged: number; same: number; quotaHit: boolean }> {
  const result = { judged: 0, same: 0, quotaHit: false };
  const heroes = await pool.query<{ id: number; name: string; story: string }>(
    `select c.id, c.name, c.story
       from candidates c
      where exists (select 1 from x_mentions m
                     where m.candidate_id = c.id and m.same_story is null and m.judge_attempts < $1)
      order by c.id
      limit $2`,
    [MAX_JUDGE_ATTEMPTS, HEROES_PER_CALL],
  );

  for (const hero of heroes.rows) {
    const posts = await pool.query<{ post_id: string; text: string }>(
      `select post_id, text from x_mentions
        where candidate_id = $1 and same_story is null and judge_attempts < $2
        order by views desc nulls last, post_id
        limit 15`,
      [hero.id, MAX_JUDGE_ATTEMPTS],
    );
    if (posts.rows.length === 0) continue;
    const ids = posts.rows.map((p) => p.post_id);
    await pool.query(
      'update x_mentions set judge_attempts = judge_attempts + 1 where candidate_id = $1 and post_id = any ($2::text[])',
      [hero.id, ids],
    );

    try {
      const answer = await generateJson(
        buildSameStoryPrompt({ heroName: hero.name, story: hero.story, posts: posts.rows }),
        sameStorySchema(),
        'x_same_story',
      );
      const verdicts = parseSameStory(answer.text, posts.rows.length);
      if (!verdicts) continue; // unusable answer: the attempt is spent, the posts stay "not judged"
      for (let i = 0; i < ids.length; i++) {
        await pool.query('update x_mentions set same_story = $3 where candidate_id = $1 and post_id = $2', [hero.id, ids[i], verdicts[i]]);
        result.judged++;
        if (verdicts[i]) result.same++;
      }
    } catch (err) {
      await pool.query(
        'update x_mentions set judge_attempts = greatest(judge_attempts - 1, 0) where candidate_id = $1 and post_id = any ($2::text[])',
        [hero.id, ids],
      );
      if (err instanceof QuotaError) {
        result.quotaHit = true;
        break;
      }
      throw err;
    }
  }
  return result;
}

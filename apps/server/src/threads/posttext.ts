/** Writes the text of the post for accepted heroes whose clip search is over. */
import { buildPostTextPrompt, parsePostText, postTextSchema } from '@xdao/shared';
import { config } from '../config';
import { pool } from '../db';
import { generateJson, QuotaError } from '../llm';

const PER_CALL = 3;
const MAX_ATTEMPTS = 2;

export async function writePostTexts(): Promise<{ written: number; quotaHit: boolean }> {
  const result = { written: 0, quotaHit: false };
  const { rows } = await pool.query<{
    id: number;
    name: string;
    story: string;
    year_public: number | null;
    counterpart: string | null;
    descriptor: string | null;
    sample: string | null;
    quote: string | null;
  }>(
    `select c.id, c.name, c.story, c.year_public, c.counterpart, h.descriptor, p.text as sample,
            (select k.quote from clips k where k.candidate_id = c.id and k.verdict = 'ok' order by k.id limit 1) as quote
       from candidates c
       join threads t on t.id = c.thread_id
       left join heroes h on h.id = c.hero_id
       left join x_posts p on p.id = t.source_post_id
      where c.status = 'accepted'
        and c.clip_state <> 'pending'
        and c.post_text is null
        and c.post_text_attempts < $1
        and t.status <> 'failed'
      order by c.id
      limit $2`,
    [MAX_ATTEMPTS, PER_CALL],
  );

  for (const c of rows) {
    await pool.query('update candidates set post_text_attempts = post_text_attempts + 1 where id = $1', [c.id]);
    try {
      const answer = await generateJson(
        buildPostTextPrompt({
          heroName: c.name,
          descriptor: c.descriptor,
          story: c.story,
          yearPublic: c.year_public,
          counterpart: c.counterpart,
          quote: c.quote,
          sample: c.sample,
          maxChars: config.postMaxChars,
        }),
        postTextSchema(),
        'post_text',
      );
      const text = parsePostText(answer.text, config.postMaxChars);
      if (!text) continue;
      await pool.query('update candidates set post_text = $2 where id = $1', [c.id, text]);
      result.written++;
    } catch (err) {
      if (err instanceof QuotaError) {
        await pool.query('update candidates set post_text_attempts = greatest(post_text_attempts - 1, 0) where id = $1', [c.id]);
        result.quotaHit = true;
        break;
      }
      // One hero's trouble must not stop the others; the attempt is spent.
    }
  }
  return result;
}

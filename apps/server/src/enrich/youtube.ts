/** How many views the hero's biggest video on YouTube has: one search per hero, no model involved. */
import { bestViews } from '@xdao/shared';
import { youtube, YouTubeRests } from '../clips/gate';
import { searchYouTube } from '../clips/youtube';
import { pool } from '../db';

/** One a minute: the number is a hint on the card, and every search is one more request from an address YouTube already turns away now and then. */
const PER_TICK = 1;
const RESULTS = 20;

/** One after another: several searches at once from one address look like an attack to YouTube. */
export async function measureYouTube(): Promise<number> {
  if (youtube.resting()) return 0;
  const { rows } = await pool.query<{ id: number; name: string }>(
    `select id, name from candidates
      where status = 'accepted' and youtube_at is null and created_at > now() - interval '30 days'
        -- Only a hint: the slow line to YouTube belongs to the clips while any is being looked for.
        and not exists (select 1 from candidates busy where busy.clip_started_at > now() - interval '1 hour')
      order by id desc limit $1`,
    [PER_TICK],
  );
  let done = 0;
  for (const row of rows) {
    let best: number | null = null;
    try {
      best = bestViews(await searchYouTube(row.name, RESULTS), row.name);
    } catch (err) {
      if (err instanceof YouTubeRests) return done;
    }
    done++;
    // Marked also when nothing came: the number is a hint, not worth asking for again and again.
    await pool.query('update candidates set youtube_max = $2, youtube_at = now() where id = $1', [row.id, best]);
  }
  return done;
}

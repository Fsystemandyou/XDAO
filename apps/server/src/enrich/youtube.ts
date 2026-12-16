/** How many views the hero's biggest video on YouTube has: one search per hero, no model involved. */
import { bestViews } from '@xdao/shared';
import { searchYouTube } from '../clips/youtube';
import { pool } from '../db';

const PER_TICK = 3;
const RESULTS = 20;

/** One after another: several searches at once from one address look like an attack to YouTube. */
export async function measureYouTube(): Promise<number> {
  const { rows } = await pool.query<{ id: number; name: string }>(
    `select id, name from candidates
      where status = 'accepted' and youtube_at is null and created_at > now() - interval '30 days'
      order by id desc limit $1`,
    [PER_TICK],
  );
  for (const row of rows) {
    const best = await searchYouTube(row.name, RESULTS).then((videos) => bestViews(videos, row.name), () => null);
    // Marked also when nothing came: the number is a hint, not worth asking for again and again.
    await pool.query('update candidates set youtube_max = $2, youtube_at = now() where id = $1', [row.id, best]);
  }
  return rows.length;
}

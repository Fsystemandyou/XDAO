/** The results of all the team's accounts together, for whoever writes the next post and for the operator to see. */
import { buildPicture, judge, learn, type JudgedPost, type Learned, type PostAnalysis, type ToldCause } from '@xdao/shared';
import { config } from '../config';
import { pool } from '../db';
import { loadPicturePosts } from './accounts';

async function loadCauses(postIds: string[]): Promise<ToldCause[]> {
  const { rows } = await pool.query<{ post_id: string; causes: PostAnalysis['causes'] | null }>(
    `select post_id, causes from (
       select distinct on (post_id) post_id, id, result->'causes' as causes from post_analyses
        where state = 'done' and post_id = any($1::text[]) order by post_id, id desc) last
      order by id desc limit 40`,
    [postIds],
  );
  return rows.flatMap((r) => (r.causes ?? []).map((c) => ({ ...c, postId: r.post_id })));
}

/** Every account's posts are judged against that account, so that a big one does not drown a small one. */
export async function loadLearned(nicheId: number): Promise<Learned> {
  const now = new Date();
  const { rows } = await pool.query<{ id: number }>('select id from own_accounts where niche_id = $1 and removed_at is null', [nicheId]);
  const posts = await loadPicturePosts(rows.map((r) => r.id));
  const judged: JudgedPost[] = [...posts.values()].flatMap((list) => judge(list, now));
  return learn(judged, buildPicture(judged, config.reportTimeZone).traits, await loadCauses(judged.map((p) => p.postId)));
}

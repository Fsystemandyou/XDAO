/**
 * "Анализировать" on one of the team's posts. Counts what can be counted, finds posts to compare with, looks at the
 * videos, and only then asks a model for the causes and for a stronger variant. The panel records the request; this
 * runs in the dispatcher.
 */
import {
  betterSchema,
  buildBetterPrompt,
  buildCausePrompt,
  causeSchema,
  parseBetter,
  parseCauses,
  POST_LONG_CHARS,
  type AccountPost,
  type Better,
  type CauseRequest,
  type PeerPost,
  type PostAnalysis,
  type VideoLook,
} from '@xdao/shared';
import { serviceRests } from '../collect/bylink';
import { config } from '../config';
import { pool } from '../db';
import { generateJson, QuotaError, visionConfigured } from '../llm';
import { loadOwnAccount } from './accounts';
import { buildFacts } from './facts';
import { findPeers, loadCorpus } from './peers';
import { askStatus } from './profile';
import { lookAtPostVideo } from './video';

const AT_ONCE = 2;
/** The post's own video and those of so many stronger ones. */
const VIDEOS_OF_PEERS = 2;
const NICHE_DAYS = 60;
const MAX_RESUMES = 3;

/** The work was taken from this dispatcher or removed: nothing is written. */
class Gone extends Error {}

async function watchVideos(post: AccountPost, peers: PeerPost[], known: Map<string, string>): Promise<{ videos: VideoLook[]; note: string | null }> {
  const moving = post.media?.kind === 'video';
  const wanted = [
    ...(moving ? [{ of: 'SELF', postId: post.postId, text: post.text }] : []),
    ...peers.filter((p) => p.side === 'strong' && p.media?.kind === 'video').slice(0, VIDEOS_OF_PEERS).map((p) => ({ of: p.id, postId: p.postId, text: p.text })),
  ];
  if (wanted.length === 0) return { videos: [], note: null };
  if (!visionConfigured()) return { videos: [], note: 'Видео не смотрели: смотреть кадры умеет только Claude, а он выключен в настройках.' };
  const looked = await Promise.all(
    wanted.map(async (w, i): Promise<VideoLook | null> => {
      try {
        let url = known.get(w.postId) ?? null;
        if (!url && config.postReadUrl && !serviceRests()) {
          await new Promise((r) => setTimeout(r, i * 1000));
          url = (await askStatus(w.postId))?.videoUrl ?? null;
          if (!url) {
            // The service now and then does not find a post it gives a moment later.
            await new Promise((r) => setTimeout(r, 4000));
            url = (await askStatus(w.postId))?.videoUrl ?? null;
          }
        }
        // Listening takes the longest, one video at a time: only the post's own is worth the wait.
        const note = url ? await lookAtPostVideo(url, w.text, w.of === 'SELF') : null;
        if (!note) console.error(`${new Date().toISOString()} [разбор] видео поста ${w.postId}: ${url ? 'не посмотрено' : 'адрес не отдали'}`);
        return note ? { of: w.of, note } : null;
      } catch (err) {
        if (err instanceof QuotaError) throw err;
        // Without the look the rest still stands.
        console.error(`${new Date().toISOString()} [разбор] видео поста ${w.postId}: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      }
    }),
  );
  const videos = looked.filter((v): v is VideoLook => v !== null);
  const missed = moving && !videos.some((v) => v.of === 'SELF');
  return { videos, note: missed ? 'Видео этого поста посмотреть не удалось, поэтому о нём выводов нет.' : null };
}

/** Asks up to twice: now and then an answer cannot be read. */
async function asked<T>(prompt: string, schema: Record<string, unknown>, purpose: string, read: (text: string) => T | null): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const got = read((await generateJson(prompt, schema, purpose)).text);
    if (got) return got;
  }
  return null;
}

const ago = (hours: number) => (hours < 72 ? `${Math.max(1, Math.round(hours))} ч` : `${Math.round(hours / 24)} д`);

async function analyse(jobId: number, postId: string): Promise<PostAnalysis> {
  const step = async (n: number) => {
    const { rowCount } = await pool.query(`update post_analyses set step = $2 where id = $1 and state = 'running'`, [jobId, n]);
    if (!rowCount) throw new Gone();
  };
  await step(0);
  const { rows } = await pool.query<{ account_id: number | null; niche_id: number }>('select own_account_id as account_id, niche_id from x_posts where id = $1', [postId]);
  const loaded = rows[0]?.account_id ? await loadOwnAccount(rows[0].account_id) : null;
  const post = loaded?.posts.find((p) => p.postId === postId);
  if (!loaded || !post) throw new Error('Пост не найден: аккаунт убрали из списка, или посту больше 90 дней.');
  if (post.measures.views.now === null) throw new Error('Просмотры этого поста ещё не прочитаны. Попробуйте через полчаса.');

  const corpus = await loadCorpus(rows[0]!.niche_id);
  const since = Date.now() - NICHE_DAYS * 24 * 3_600_000;
  const facts = buildFacts({
    post,
    posts: loaded.posts,
    followers: loaded.account.followers.now,
    niche: corpus.filter((r) => r.posted_at.getTime() > since).map((r) => ({ text: r.text, views: Number(r.views), video: r.media_kind === 'video', picture: r.media_kind === 'image' })),
    timeZone: config.reportTimeZone,
    now: new Date(),
  });

  await step(1);
  const { peers, videos: addresses } = await findPeers(post, loaded.posts, corpus, () => step(2));
  for (const p of peers.filter((x) => x.sameStory && Date.parse(x.postedAt) < Date.parse(post.postedAt)).slice(0, 2)) {
    facts.push({ id: `F${facts.length + 1}`, text: `Ту же историю раньше выложил @${p.author}, за ${ago((Date.parse(post.postedAt) - Date.parse(p.postedAt)) / 3_600_000)} до этого поста (${p.id}).` });
  }

  await step(3);
  const { videos, note } = await watchVideos(post, peers, addresses);

  await step(4);
  const request: CauseRequest = { text: post.text, verdict: post.verdict, facts, peers, videos };
  const causes = await asked(buildCausePrompt(request), causeSchema(), 'post_causes', (text) => parseCauses(text, request));
  if (!causes) throw new Error('ИИ дважды ответил непонятно. Попробуйте ещё раз.');

  await step(5);
  let better: Better | null = null;
  if (post.text.trim()) {
    const maxChars = Math.min(POST_LONG_CHARS, Math.max(config.postMaxChars, Math.ceil([...post.text].length * 1.15)));
    const ask = buildBetterPrompt({ ...request, causes: causes.causes, lessons: causes.lessons, maxChars, hasVideo: post.media?.kind === 'video' });
    better = await asked(ask, betterSchema(), 'post_better', (text) => parseBetter(text, { text: post.text, peers, maxChars }));
  }
  return {
    verdict: post.verdict,
    times: post.times,
    facts,
    peers: peers.map((p) => (p.own ? { ...p, author: loaded.account.handle } : p)),
    videos,
    videoNote: note,
    ...causes,
    better,
    madeAt: new Date().toISOString(),
  };
}

/** Null when the work has been put into the queue, otherwise what to tell the operator. */
export async function askAnalysis(postId: string): Promise<string | null> {
  const { rowCount } = await pool.query(
    `insert into post_analyses (post_id)
     select p.id from x_posts p join own_accounts a on a.id = p.own_account_id and a.removed_at is null where p.id = $1
     on conflict (post_id) where state in ('queued', 'running') do nothing`,
    [postId],
  );
  if (rowCount) return null;
  const open = await pool.query(`select 1 from post_analyses where post_id = $1 and state in ('queued', 'running')`, [postId]);
  return open.rowCount ? 'Этот пост уже разбирается.' : 'Пост не найден среди ваших аккаунтов.';
}

/** The last finished analysis of a post. A newer one that is running or has failed does not hide it. */
export async function loadAnalysis(postId: string): Promise<PostAnalysis | null> {
  const { rows } = await pool.query<{ result: PostAnalysis }>(`select result from post_analyses where post_id = $1 and state = 'done' order by id desc limit 1`, [postId]);
  return rows[0]?.result ?? null;
}

async function runOne(id: number, postId: string): Promise<void> {
  const started = Date.now();
  try {
    const result = await analyse(id, postId);
    await pool.query(`update post_analyses set state = 'done', result = $2::jsonb, finished_at = now() where id = $1 and state = 'running'`, [id, JSON.stringify(result)]);
    console.log(`${new Date().toISOString()} [разбор] пост ${postId}: готово за ${Math.round((Date.now() - started) / 1000)} с`);
  } catch (err) {
    if (err instanceof Gone) return;
    const message = err instanceof QuotaError ? 'Лимит ИИ исчерпан, попробуйте позже.' : err instanceof Error ? err.message.slice(0, 400) : 'Неизвестная ошибка.';
    console.error(`${new Date().toISOString()} [разбор] пост ${postId}: ${message}`);
    await pool.query(`update post_analyses set state = 'error', error = $2, finished_at = now() where id = $1 and state = 'running'`, [id, message]);
  }
}

export async function runAnalyses(stopping: () => boolean): Promise<void> {
  const running = new Map<number, Promise<void>>();
  while (!stopping()) {
    try {
      // "Running" in the database and not here: dropped by a dispatcher that was closed. It starts anew, but not for ever.
      await pool.query(
        `update post_analyses
            set state = case when resumed + 1 >= $2 then 'error' else 'queued' end,
                error = case when resumed + 1 >= $2 then 'Разбор несколько раз прерывался. Нажмите ещё раз.' else error end,
                finished_at = case when resumed + 1 >= $2 then now() end, step = 0, started_at = null, resumed = resumed + 1
          where state = 'running' and not (id = any($1::bigint[]))`,
        [[...running.keys()], MAX_RESUMES],
      );
      while (running.size < AT_ONCE) {
        const { rows } = await pool.query<{ id: string; post_id: string }>(
          `update post_analyses set state = 'running', started_at = now(), error = null
            where id = (select id from post_analyses where state = 'queued' order by id limit 1 for update skip locked)
            returning id, post_id`,
        );
        const job = rows[0];
        if (!job) break;
        const id = Number(job.id);
        running.set(id, runOne(id, job.post_id).catch((err) => console.error('[разбор]', err)).finally(() => running.delete(id)));
      }
    } catch (err) {
      console.error(`[разбор] очередь: ${err instanceof Error ? err.message : String(err)}`);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  await Promise.allSettled(running.values());
}

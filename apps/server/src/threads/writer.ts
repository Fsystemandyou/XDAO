/**
 * Does what the operator asked for with one hero: write a post, change it, cut the clip anew.
 * The panel only records the request (table post_jobs); this runs in the dispatcher, beside its
 * ordinary work, so that a click is answered in seconds even while a thread is searching.
 *
 * Writing: collect facts from the web (once per hero, kept), read the words of the clip, write
 * in the chosen style, check against the facts. Three model calls, two when the facts are there.
 */
import {
  buildCheckPrompt,
  buildEditPrompt,
  buildFactsPrompt,
  buildPagesPrompt,
  buildWritePrompt,
  checkSchema,
  codeRemarks,
  enoughPages,
  factsSchema,
  heldAgainstPages,
  isOwnFile,
  joinRemarks,
  languageFits,
  material,
  parseFacts,
  parsePostText,
  parseRemarks,
  POST_LONG_CHARS,
  postTextSchema,
  subtitlesBetween,
  type ClipStyle,
  type ClipWords,
  type Dossier,
  type PostJobKind,
  type PostStyle,
  type Remark,
} from '@xdao/shared';
import { recutClip } from '../clips/cutter';
import { clipFromFile, clipFromLink, findAnotherClip } from '../clips/finder';
import { sweepOwn } from '../clips/own';
import { styleClip } from '../clips/stylist';
import { refusedHere, youtube, YouTubeRests } from '../clips/gate';
import { subtitles } from '../clips/youtube';
import { config } from '../config';
import { pool } from '../db';
import { generateJson, generateSearchJson, QuotaError } from '../llm';
import { forThread } from '../llm/account';
import { collectPages } from '../web/pages';

const AT_ONCE = 2;

type JobRow = {
  id: number;
  candidate_id: number;
  kind: PostJobKind;
  style: PostStyle | null;
  long: boolean | null;
  instruction: string | null;
  clip_id: number | null;
  start_s: number | null;
  end_s: number | null;
  clip_style: ClipStyle | null;
};

type Subject = {
  name: string;
  story: string;
  year_public: number | null;
  counterpart: string | null;
  descriptor: string | null;
  sample: string | null;
  own_style: string;
  dossier: Dossier | null;
  post_text: string | null;
  post_remarks: Remark[];
  sources: { url: string; title: string | null }[];
  youtube_id: string | null;
  start_s: number | null;
  end_s: number | null;
  clip_title: string | null;
  clip_channel: string | null;
  seen_note: string | null;
  shows_action: boolean | null;
};

/** The operator pressed "Отмена": the work stops between two steps and changes nothing. */
class Cancelled extends Error {}

async function step(jobId: number, index: number): Promise<void> {
  const { rowCount } = await pool.query(`update post_jobs set step = $2 where id = $1 and state = 'running'`, [jobId, index]);
  if (!rowCount) throw new Cancelled();
}

async function loadSubject(candidateId: number): Promise<Subject> {
  const { rows } = await pool.query<Subject>(
    `select c.name, c.story, c.year_public, c.counterpart, h.descriptor, p.text as sample, n.own_style,
            c.dossier, c.post_text, c.post_remarks,
            coalesce((select jsonb_agg(jsonb_build_object('url', s.url, 'title', s.title) order by s.id) from candidate_sources s where s.candidate_id = c.id), '[]'::jsonb) as sources,
            k.youtube_id, k.start_s, k.end_s, k.title as clip_title, k.channel as clip_channel, k.seen_note, k.shows_action
       from candidates c
       join threads t on t.id = c.thread_id
       join niches n on n.id = t.niche_id
       left join heroes h on h.id = c.hero_id
       left join x_posts p on p.id = t.source_post_id
       left join lateral (select * from clips where candidate_id = c.id and verdict = 'ok' order by id limit 1) k on true
      where c.id = $1 and c.status = 'accepted'`,
    [candidateId],
  );
  if (!rows[0]) throw new Error('Герой не найден.');
  return rows[0];
}

async function clipWords(s: Subject, must = false): Promise<ClipWords | null> {
  if (!s.youtube_id || s.start_s === null || s.end_s === null) return null;
  // Without subtitles the post is still written: the clip is then known by what is seen in it.
  // A check is another matter: without the words it would call true quotes invented.
  const segments = isOwnFile(s.youtube_id) ? [] : await subtitles(s.youtube_id).catch((err: unknown) => {
    if (must && (err instanceof YouTubeRests || refusedHere(String(err)))) throw new YouTubeRests();
    return [];
  });
  const words = subtitlesBetween(segments, s.start_s, s.end_s, 4000).replace(/^\[\d+\] /gm, '').replace(/\n/g, ' ');
  return { title: s.clip_title, channel: s.clip_channel, seen: s.shows_action ? s.seen_note : null, words };
}

/** The remarks on a text. A check that failed says so itself: a text nobody checked must not look clean. */
async function check(text: string, source: string): Promise<Remark[]> {
  const code = codeRemarks(text, source);
  const answer = await generateJson(buildCheckPrompt({ text, material: source }), checkSchema(), 'post_check');
  const model = parseRemarks(answer.text, text);
  if (!model) throw new Error('Сверка фактов не прочиталась.');
  return joinRemarks(model, code);
}

/** The verdict on the present text, kept beside it when the text becomes the previous one. */
const CHECK_NOW = `jsonb_build_object('remarks', post_remarks, 'checked', post_checked)`;

async function save(jobId: number, candidateId: number, text: string, { remarks, checked }: Checked): Promise<void> {
  // One statement with the job's state in it: a job cancelled at the last moment saves nothing.
  const { rowCount } = await pool.query(
    `update candidates c
        set post_prev = case when c.post_text is distinct from $3 then c.post_text else c.post_prev end,
            post_prev_check = case when c.post_text is distinct from $3 then ${CHECK_NOW} else c.post_prev_check end,
            post_text = $3, post_remarks = $4::jsonb, post_checked = $5
       from post_jobs j
      where c.id = $2 and j.id = $1 and j.state = 'running'`,
    [jobId, candidateId, text, JSON.stringify(remarks), checked],
  );
  if (!rowCount) throw new Cancelled();
}

type Checked = { remarks: Remark[]; checked: boolean };

/** After writing: a check that failed must not throw the paid text away. The panel then says that nobody checked it. */
async function checkOrSay(text: string, source: string): Promise<Checked> {
  try {
    return { remarks: await check(text, source), checked: true };
  } catch (err) {
    console.error(`[посты] сверка не удалась: ${err instanceof Error ? err.message : String(err)}`);
    return { remarks: codeRemarks(text, source), checked: false };
  }
}

const subjectOf = (s: Subject) => ({ heroName: s.name, descriptor: s.descriptor, story: s.story, yearPublic: s.year_public, counterpart: s.counterpart });

/** Fewer facts than this from our own pages: the model is sent to the web after all. */
const ENOUGH_FACTS = 6;

/**
 * Facts from pages the panel found and read itself; the model writes them out and the code holds them
 * against the pages, so the small model is enough. Null when there are too few pages or facts.
 */
export async function factsFromPages(subject: ReturnType<typeof subjectOf>, sources: Subject['sources']): Promise<Dossier | null> {
  const pages = await collectPages(subject, sources);
  if (!enoughPages(pages)) {
    console.log(`${new Date().toISOString()} [посты] ${subject.heroName}: своих страниц мало (${pages.length}), факты ищет ИИ`);
    return null;
  }
  const read = parseFacts((await generateJson(buildPagesPrompt(subject, pages), factsSchema(), 'post_facts')).text);
  const dossier = read && heldAgainstPages(read, pages);
  console.log(`${new Date().toISOString()} [посты] ${subject.heroName}: страниц ${pages.length}, фактов ${dossier?.facts.length ?? 0} из ${read?.facts.length ?? 0}, цитат ${dossier?.quotes.length ?? 0} из ${read?.quotes.length ?? 0}`);
  return dossier && dossier.facts.length >= ENOUGH_FACTS ? dossier : null;
}

/** The facts about the story with their links: from the web the first time, then from the database. */
async function facts(job: JobRow, s: Subject): Promise<Dossier> {
  if (s.dossier) return s.dossier;
  const dossier =
    (await factsFromPages(subjectOf(s), s.sources)) ??
    parseFacts((await generateSearchJson(buildFactsPrompt({ ...subjectOf(s), sources: s.sources.map((x) => x.url) }), factsSchema(), 'post_facts')).text);
  if (!dossier) throw new Error('Не удалось собрать факты по этой истории: источники не открылись или в них мало сведений. Попробуйте ещё раз.');
  const { rowCount } = await pool.query(`update candidates c set dossier = $3::jsonb from post_jobs j where c.id = $2 and j.id = $1 and j.state = 'running'`, [job.id, job.candidate_id, JSON.stringify(dossier)]);
  if (!rowCount) throw new Cancelled();
  return dossier;
}

/** Checks a text that is already there: one changed by hand, or written before facts were collected. */
async function checkOnly(job: JobRow): Promise<void> {
  const s = await loadSubject(job.candidate_id);
  if (!s.post_text) throw new Error('Сверять нечего: текста ещё нет.');
  await step(job.id, 0);
  const dossier = await facts(job, s);
  await step(job.id, 1);
  const source = material(dossier, await clipWords(s, true), s.descriptor);
  await step(job.id, 2);
  const remarks = await check(s.post_text, source);
  // Only if the text is still the one that was read and nobody cancelled.
  const { rowCount } = await pool.query(
    `update candidates c set post_remarks = $3::jsonb, post_checked = true from post_jobs j
      where c.id = $2 and c.post_text = $4 and j.id = $1 and j.state = 'running'`,
    [job.id, job.candidate_id, JSON.stringify(remarks), s.post_text],
  );
  if (!rowCount) throw new Cancelled();
}

async function write(job: JobRow): Promise<void> {
  const s = await loadSubject(job.candidate_id);
  const subject = subjectOf(s);

  await step(job.id, 0);
  const dossier = await facts(job, s);

  await step(job.id, 1);
  const clip = await clipWords(s);
  const source = material(dossier, clip, s.descriptor);

  await step(job.id, 2);
  const maxChars = job.long ? POST_LONG_CHARS : config.postMaxChars;
  const prompt = buildWritePrompt({ ...subject, style: job.style ?? 'C', ownStyle: s.own_style, sample: s.sample, material: source, hasClip: clip !== null, maxChars });
  let text: string | null = null;
  for (let attempt = 0; attempt < 2 && !text; attempt++) {
    const answer = await generateJson(prompt, postTextSchema(), 'post_text');
    const read = parsePostText(answer.text, maxChars);
    if (read && languageFits(read, s.sample)) text = read;
  }
  if (!text) throw new Error('ИИ дважды написал текст не на том языке или не той длины. Попробуйте ещё раз.');

  await step(job.id, 3);
  await save(job.id, job.candidate_id, text, await checkOrSay(text, source));
  // Written anew: it is a draft again even if the old one was put away.
  await pool.query('update candidates set written_at = now(), hidden_at = null where id = $1', [job.candidate_id]);
}

async function edit(job: JobRow): Promise<void> {
  const s = await loadSubject(job.candidate_id);
  if (!s.post_text || !job.instruction) throw new Error('Править нечего: текста ещё нет.');
  const clip = await clipWords(s);
  // A text written before facts were collected has only the story to lean on, and that is too thin to check against.
  const dossier: Dossier = s.dossier ?? { facts: [{ text: s.story, url: s.sources[0]?.url ?? '' }], quotes: [], unknown: [] };
  const source = material(dossier, clip, s.descriptor);
  const length = [...s.post_text].length;
  // A text the operator made longer than usual may stay that long.
  const maxChars = length > config.postMaxChars ? Math.max(POST_LONG_CHARS, Math.ceil(length * 1.1)) : config.postMaxChars;

  await step(job.id, 0);
  const prompt = buildEditPrompt({ text: s.post_text, instruction: job.instruction, remarks: s.post_remarks, material: source, maxChars });
  let text: string | null = null;
  // Too long an answer is refused, not cut: the end of a ready post must not vanish unnoticed.
  for (let attempt = 0; attempt < 2 && !text; attempt++) {
    text = parsePostText((await generateJson(prompt, postTextSchema(), 'post_edit')).text, maxChars, { cut: false });
  }
  if (!text) throw new Error(`Правка не получилась: ответ не прочитался или вышел длиннее ${maxChars} знаков. Текст остался прежним.`);

  await step(job.id, 1);
  await save(job.id, job.candidate_id, text, s.dossier ? await checkOrSay(text, source) : { remarks: [], checked: false });
}

/** The texts, the present and the previous one, were checked against the words of the clip that was there before. */
const clipChanged = (candidateId: number) =>
  pool.query(`update candidates set post_checked = false, post_prev_check = post_prev_check || '{"checked": false}'::jsonb where id = $1`, [candidateId]);

async function trim(job: JobRow): Promise<void> {
  if (job.clip_id === null || job.start_s === null || job.end_s === null) throw new Error('Не указан отрезок.');
  await step(job.id, 0);
  const problem = await recutClip(job.clip_id, job.start_s, job.end_s);
  if (problem) throw new Error(`${problem} Прежний клип остался на месте.`);
  await clipChanged(job.candidate_id);
  const undressed = job.clip_style && (await styleClip(job.clip_id, job.clip_style));
  if (undressed) throw new Error(`Клип обрезан, но оформление не легло: ${undressed}`);
}

async function style(job: JobRow): Promise<void> {
  if (job.clip_id === null || !job.clip_style) throw new Error('Не указано оформление.');
  await step(job.id, 0);
  const problem = await styleClip(job.clip_id, job.clip_style);
  if (problem) throw new Error(`${problem} Прежний файл остался на месте.`);
}

async function clip(job: JobRow): Promise<void> {
  const s = await loadSubject(job.candidate_id);
  await step(job.id, 0);
  const target = { candidateId: job.candidate_id, heroName: s.name, story: s.story, counterpart: s.counterpart };
  const edges = job.start_s !== null && job.end_s !== null ? { startS: job.start_s, endS: job.end_s } : null;
  // For this kind of work the instruction is the video the operator named, or his own file.
  const problem = !job.instruction
    ? await findAnotherClip(target)
    : isOwnFile(job.instruction)
      ? await clipFromFile(target, job.instruction, edges).finally(() => sweepOwn().catch(() => undefined))
      : await clipFromLink(target, job.instruction, edges);
  if (problem) throw new Error(problem);
  await clipChanged(job.candidate_id);
}

const WORK: Record<PostJobKind, (job: JobRow) => Promise<void>> = { write, edit, trim, check: checkOnly, clip, style };

/** Checks that wait for YouTube to give the words of the clip, and since when. They go back to the queue with the reason. */
const waiting = new Map<number, number>();
const WAIT_MS = 5 * 60_000;

async function runJob(job: JobRow): Promise<void> {
  const started = Date.now();
  try {
    const { rows } = await pool.query<{ thread_id: number }>('select thread_id from candidates where id = $1', [job.candidate_id]);
    await forThread(rows[0]!.thread_id, () => WORK[job.kind](job));
    await pool.query(`update post_jobs set state = 'done', finished_at = now() where id = $1 and state = 'running'`, [job.id]);
    console.log(`${new Date().toISOString()} [посты] ${job.kind}, герой ${job.candidate_id}: готово за ${Math.round((Date.now() - started) / 1000)} с`);
  } catch (err) {
    if (err instanceof Cancelled) {
      // Usually the operator has closed it already; a job must in no case stay "running" for ever.
      await pool.query(`update post_jobs set state = 'cancelled', finished_at = now() where id = $1 and state = 'running'`, [job.id]);
      return;
    }
    // Only a check waits: the operator can take it back, and everything else says at once what is wrong.
    if (err instanceof YouTubeRests && job.kind === 'check') {
      waiting.set(Number(job.id), Date.now());
      await pool.query(`update post_jobs set state = 'queued', step = 0, started_at = null, error = $2 where id = $1 and state = 'running'`, [job.id, 'Ждёт слов клипа: YouTube сейчас не отдаёт ролики этому серверу. Сверка начнётся сама, когда он ответит.']);
      return;
    }
    const message = err instanceof QuotaError ? 'Лимит ИИ исчерпан, попробуйте позже.' : err instanceof Error ? err.message.slice(0, 400) : 'Неизвестная ошибка.';
    console.error(`${new Date().toISOString()} [посты] ${job.kind}, герой ${job.candidate_id}: ${message}`);
    await pool.query(`update post_jobs set state = 'error', error = $2, finished_at = now() where id = $1 and state = 'running'`, [job.id, message]);
  }
}

/** Takes requests as they come, at most two at once, until told to stop. */
export async function runPostJobs(stopping: () => boolean): Promise<void> {
  const running = new Map<number, Promise<void>>();
  // A clip takes minutes, and a whole thread of them may be asked for: one place is always left for the rest.
  const clips = new Set<number>();
  while (!stopping()) {
    try {
      // "Running" in the database and not here: dropped halfway, by a dispatcher that was closed or
      // by a database that went away before the end could be written. It starts anew.
      await pool.query(`update post_jobs set state = 'queued', step = 0, started_at = null where state = 'running' and not (id = any($1::bigint[]))`, [[...running.keys()]]);
      while (running.size < AT_ONCE) {
        const { rows } = await pool.query<JobRow>(
          `update post_jobs set state = 'running', started_at = now(), error = null
            where id = (select id from post_jobs where state = 'queued' and (kind <> 'clip' or $1) and not (id = any($2::bigint[])) order by id limit 1 for update skip locked)
            returning id, candidate_id, kind, style, long, instruction, clip_id, start_s, end_s, clip_style`,
          [clips.size < AT_ONCE - 1, [...waiting].filter(([, since]) => youtube.resting() || Date.now() - since < WAIT_MS).map(([id]) => id)],
        );
        const job = rows[0];
        if (!job) break;
        const id = Number(job.id);
        if (job.kind === 'clip') clips.add(id);
        running.set(id, runJob(job).catch((err) => console.error('[посты]', err)).finally(() => {
          running.delete(id);
          clips.delete(id);
        }));
      }
    } catch (err) {
      console.error(`[посты] очередь: ${err instanceof Error ? err.message : String(err)}`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  await Promise.allSettled(running.values());
}

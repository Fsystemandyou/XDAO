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
  copiedFrom,
  enoughPages,
  factsSchema,
  followsSample,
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
  stepsSchema,
  subtitlesBetween,
  teaches,
  type ClipStyle,
  type ClipWords,
  type Dossier,
  type PostJobKind,
  type PostStyle,
  type Remark,
} from '@xdao/shared';
import { basename, join } from 'node:path';
import { clipsDir, recutClip, TAKEN_BACK } from '../clips/cutter';
import { canHear, hear } from '../clips/speech';
import { clipFromFile, clipFromLink, Dropped, findAnotherClip, listVideos } from '../clips/finder';
import { sweepOwn } from '../clips/own';
import { placedByFace } from '../clips/face';
import { styleClip } from '../clips/stylist';
import { videoInfo } from '../clips/youtube';
import { canWatch, watchHero, watchLink } from '../clips/watch';
import { refusedHere, videosOff, youtube, YouTubeRests } from '../clips/gate';
import { subtitles } from '../clips/youtube';
import { config } from '../config';
import { pool } from '../db';
import { generateJson, generateSearchJson, QuotaError } from '../llm';
import { forThread } from '../llm/account';
import { loadLearned } from '../ours/learned';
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
  niche_id: number;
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
  clip_id: number | null;
  clip_file: string | null;
  clip_length: string | null;
  heard: { file: string; language: string | null; text: string } | null;
};

/** The operator pressed "Отмена": the work stops between two steps and changes nothing. */
class Cancelled extends Error {}

async function step(jobId: number, index: number): Promise<void> {
  const { rowCount } = await pool.query(`update post_jobs set step = $2 where id = $1 and state = 'running'`, [jobId, index]);
  if (!rowCount) throw new Cancelled();
}

async function loadSubject(candidateId: number): Promise<Subject> {
  const { rows } = await pool.query<Subject>(
    `select n.id as niche_id, c.name, c.story, c.year_public, c.counterpart, h.descriptor, p.text as sample, n.own_style,
            c.dossier, c.post_text, c.post_remarks,
            coalesce((select jsonb_agg(jsonb_build_object('url', s.url, 'title', s.title) order by s.id) from candidate_sources s where s.candidate_id = c.id), '[]'::jsonb) as sources,
            k.youtube_id, k.start_s, k.end_s, k.title as clip_title, k.channel as clip_channel, k.seen_note, k.shows_action,
            k.id as clip_id, case when k.file_state = 'ready' then coalesce(k.clean_name, k.file_name) end as clip_file, k.duration_s as clip_length, k.heard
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

/** The words of the cut clip itself, recognised here when there are no subtitles. Once for each cut. */
async function heardWords(s: Subject): Promise<string> {
  if (!s.clip_file || !s.clip_id || !canHear()) return '';
  if (s.heard?.file === s.clip_file) return s.heard.text;
  try {
    const said = await hear(join(clipsDir(), basename(s.clip_file)), Number(s.clip_length ?? 140));
    const heard = { file: s.clip_file, language: said.language, text: said.segments.map((x) => x.text).join(' ').slice(0, 4000) };
    await pool.query('update clips set heard = $2::jsonb where id = $1', [s.clip_id, JSON.stringify(heard)]);
    return heard.text;
  } catch (err) {
    console.error(`[посты] слова клипа ${s.clip_id}: ${err instanceof Error ? err.message : String(err)}`);
    return '';
  }
}

async function clipWords(s: Subject, must = false): Promise<ClipWords | null> {
  if (!s.youtube_id || s.start_s === null || s.end_s === null) return null;
  // Without subtitles the post is still written: the clip is then known by what is seen in it.
  // A check is another matter: without the words it would call true quotes invented.
  const segments = isOwnFile(s.youtube_id) ? [] : await subtitles(s.youtube_id).catch((err: unknown) => {
    // With videos switched off they will never come: the words are then heard in the cut file itself.
    if (must && !videosOff() && (err instanceof YouTubeRests || refusedHere(String(err)))) throw new YouTubeRests();
    return [];
  });
  const words = segments.length > 0 ? subtitlesBetween(segments, s.start_s, s.end_s, 4000).replace(/^\[\d+\] /gm, '').replace(/\n/g, ' ') : await heardWords(s);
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

const subjectOf = (s: Subject) => ({ heroName: s.name, descriptor: s.descriptor, story: s.story, yearPublic: s.year_public, counterpart: s.counterpart, sample: s.sample });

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
  // Without the results of our own posts a text is written as before.
  const results = await loadLearned(s.niche_id).catch((err: unknown) => {
    console.error(`[посты] итоги наших постов не прочитались: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  });
  let learned = results && teaches(results) ? results : null;
  const how = { style: job.style ?? 'C', ownStyle: s.own_style, sample: s.sample };
  const follows = followsSample(how);
  const shown = learned ? [...learned.strong, ...learned.weak].map((p) => ({ id: p.postId, text: p.opening })) : [];
  let text: string | null = null;
  let tooLong = 0;
  let copied = false;
  for (let attempt = 0; attempt < 2 && !text; attempt++) {
    const prompt = buildWritePrompt({ ...subject, ...how, material: source, hasClip: clip !== null, maxChars, learned });
    // A text over the limit used to be cut at the last sentence that fits, and what went was its last paragraph: the thought
    // the post was written for. The first time it is asked for again, with the numbers; only the second answer is cut.
    const ask = tooLong ? `${prompt}\n\nYour previous text was ${tooLong} characters long, and nothing over ${maxChars} can be published. Write the whole post again, shorter, within the length asked for above, with its ending: nothing will be cut off for you.` : copied ? `${prompt}\n\nYour previous text repeated whole phrases of the sample. Write it again: the same steps, but every sentence in words of its own.` : prompt;
    const answer = await generateJson(ask, follows ? stepsSchema() : postTextSchema(), 'post_text');
    const read = parsePostText(answer.text, maxChars, { cut: attempt === 1 });
    if (read && learned && attempt === 0 && copiedFrom(read, shown, source)) {
      // It took the words of our old posts, not their manner: written once more without them.
      learned = null;
      continue;
    }
    if (read && follows && attempt === 0 && copiedFrom(read, [{ id: 'sample', text: s.sample ?? '' }], source)) {
      copied = true;
      continue;
    }
    if (read && languageFits(read, s.sample)) text = read;
    else if (!read) tooLong = [...(parsePostText(answer.text, Number.MAX_SAFE_INTEGER) ?? '')].length;
  }
  if (!text) throw new Error('ИИ дважды написал текст не на том языке или не той длины. Попробуйте ещё раз.');

  await step(job.id, 3);
  await save(job.id, job.candidate_id, text, await checkOrSay(text, source));
  // Written anew: it is a draft again even if the old one was put away.
  await pool.query('update candidates set written_at = now(), hidden_at = null where id = $1', [job.candidate_id]);
  await pool.query('update post_jobs set learned_from = $2 where id = $1', [job.id, learned?.posts ?? 0]);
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

/** True when the job is no longer running: the operator pressed "Отмена" while a file was being made. */
const takenBack = (jobId: number) => async () => !(await pool.query(`select 1 from post_jobs where id = $1 and state = 'running'`, [jobId])).rowCount;

async function trim(job: JobRow): Promise<void> {
  if (job.clip_id === null || job.start_s === null || job.end_s === null) throw new Error('Не указан отрезок.');
  await step(job.id, 0);
  const dropped = takenBack(job.id);
  const problem = await recutClip(job.clip_id, job.start_s, job.end_s, dropped);
  if (problem === TAKEN_BACK) throw new Cancelled();
  if (problem) throw new Error(`${problem} Прежний клип остался на месте.`);
  await clipChanged(job.candidate_id);
  // The new cut is already in place, so its look is put back even when the job is cancelled meanwhile:
  // a clip left without it would pass that on to every later trim.
  const undressed = job.clip_style && (await styleClip(job.clip_id, await placedByFace(job.clip_id, job.clip_style)));
  if (undressed) throw new Error(`Клип обрезан, но оформление не легло: ${undressed}`);
}

async function style(job: JobRow): Promise<void> {
  if (job.clip_id === null || !job.clip_style) throw new Error('Не указано оформление.');
  await step(job.id, 0);
  const problem = await styleClip(job.clip_id, await placedByFace(job.clip_id, job.clip_style), takenBack(job.id));
  if (problem === TAKEN_BACK) throw new Cancelled();
  if (problem) throw new Error(`${problem} Прежний файл остался на месте.`);
}

/**
 * With videos switched off the clip is the operator's work, and the panel's is to say what to take: the links, and in
 * them the stretch with its times.
 */
async function findStretch(target: Parameters<typeof listVideos>[0], link: string | null): Promise<void> {
  if (link) {
    if (!canWatch()) throw new Error('Чтобы панель нашла отрезок сама, ей нужен ключ Gemini. Он вставляется над списком роликов или во вкладке «Сбор».');
    const info = await videoInfo(link);
    if (!info) throw new Error('Ролик по ссылке не открылся: он удалён, закрыт или его нельзя показывать на других сайтах.');
    const { moment, note } = await watchLink(target, { youtubeId: link, ...info });
    if (!moment) throw new Error(`Отрезка в этом ролике нет. ${note ?? ''}`);
    return;
  }
  const { rows } = await pool.query<{ known: number | null; asked: boolean | null }>(`select jsonb_array_length(found_videos->'videos') as known, not (found_videos @> '{"web": true, "done": true}') as asked from candidates where id = $1`, [target.candidateId]);
  if (!rows[0]?.known) {
    // An empty list is an answer too, if YouTube itself was searched: a second search would bring the same.
    const ended = rows[0]?.known === 0 && (rows[0].asked || youtube.searchResting()) ? 'listed' : await listVideos(target);
    if (ended === 'wait' || ended === 'put-off') throw new Error('Поиск сейчас не удался: кончился лимит ИИ или YouTube отказывает. Попробуйте через несколько минут.');
    const { rows: now } = await pool.query<{ n: number | null }>(`select jsonb_array_length(found_videos->'videos') as n from candidates where id = $1`, [target.candidateId]);
    if (!now[0]?.n) throw new Error('Подходящих роликов о герое не нашлось. Попробуйте «Искать на YouTube».');
    if (!canWatch()) return;
  } else if (!canWatch()) throw new Error('Ролики уже найдены. Чтобы панель нашла в них отрезок сама, ей нужен ключ Gemini: он вставляется над списком роликов.');
  const found = await watchHero(target);
  if (found === 'nothing-left') throw new Error('Все ролики этого героя уже просмотрены. Дайте ссылку на другой: «Свой ролик».');
  if (found === 'none') throw new Error('В просмотренных роликах нужного места нет. Нажмите ещё раз, чтобы посмотреть остальные, или дайте ссылку: «Свой ролик».');
}

async function clip(job: JobRow): Promise<void> {
  const s = await loadSubject(job.candidate_id);
  await step(job.id, 0);
  // "Отмена" used to stop only the mark on the screen: the search went on, was paid for, and its clip took the place of the old one.
  const dropped = takenBack(job.id);
  const target = { candidateId: job.candidate_id, heroName: s.name, story: s.story, counterpart: s.counterpart, dropped, byHand: true };
  if (videosOff() && !isOwnFile(job.instruction ?? '')) return findStretch(target, job.instruction);
  // YouTube refuses this server for now. With no clip yet the operator at least gets the links, and records the stretch himself.
  if (!job.instruction && youtube.resting()) {
    const { rows } = await pool.query<{ clip_state: string; known: number | null; asked: boolean | null }>(`select clip_state, jsonb_array_length(found_videos->'videos') as known, not (found_videos @> '{"web": true, "done": true}') as asked from candidates where id = $1`, [job.candidate_id]);
    if (rows[0]?.clip_state !== 'found') {
      if (rows[0]?.known) throw new Error(`YouTube пока отказывает серверу. Запишите отрезок из найденных роликов или возьмите ролик сами: «Искать на YouTube», потом «Свой ролик».`);
      // An empty list is an answer too, if YouTube itself was searched: a second search would bring the same.
      const ended = rows[0]?.known === 0 && (rows[0].asked || youtube.searchResting()) ? 'listed' : await listVideos(target);
      if (ended === 'wait' || ended === 'put-off') throw new Error('Поиск сейчас не удался: кончился лимит ИИ или YouTube отказывает. Попробуйте через несколько минут.');
      const { rows: now } = await pool.query<{ n: number | null }>(`select jsonb_array_length(found_videos->'videos') as n from candidates where id = $1`, [job.candidate_id]);
      if (!now[0]?.n) throw new Error('Подходящих роликов о герое не нашлось. Попробуйте «Искать на YouTube».');
      return;
    }
  }
  const edges = job.start_s !== null && job.end_s !== null ? { startS: job.start_s, endS: job.end_s } : null;
  // For this kind of work the instruction is the video the operator named, or his own file.
  const problem = await (!job.instruction
    ? findAnotherClip(target)
    : isOwnFile(job.instruction)
      ? clipFromFile(target, job.instruction, edges).finally(() => sweepOwn().catch(() => undefined))
      : clipFromLink(target, job.instruction, edges)
  ).catch((err: unknown) => {
    throw err instanceof Dropped ? new Cancelled() : err;
  });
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

/** A piece of work dropped halfway this many times is not started anew. */
const MAX_RESUMES = 3;
const DROPPED = 'Работа трижды обрывалась вместе с диспетчером и больше сама не начинается. Нажмите кнопку ещё раз; если повторится, причина в журнале logs/worker.log.';

/** Takes requests as they come, at most two at once, until told to stop. */
export async function runPostJobs(stopping: () => boolean): Promise<void> {
  const running = new Map<number, Promise<void>>();
  // A clip takes minutes, and a whole thread of them may be asked for: one place is always left for the rest.
  const clips = new Set<number>();
  while (!stopping()) {
    try {
      // "Running" in the database and not here: dropped halfway, by a dispatcher that was closed or
      // by a database that went away before the end could be written. It starts anew.
      // Not for ever: work that was dropped three times may be what brings the dispatcher down.
      await pool.query(
        `update post_jobs
            set state = case when resumed + 1 >= $2 then 'error' else 'queued' end,
                error = case when resumed + 1 >= $2 then $3 else error end,
                finished_at = case when resumed + 1 >= $2 then now() else finished_at end,
                step = 0, started_at = null, resumed = resumed + 1
          where state = 'running' and not (id = any($1::bigint[]))`,
        [[...running.keys()], MAX_RESUMES, DROPPED],
      );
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

/** What the panel may ask for about one hero's post. Records the request; threads/writer.ts does the work. */
import { codeRemarks, isPlain, material, OWN_STYLE_MAX, parseYouTubeId, trimProblem, type Dossier, type ClipStyle, type Remark, type StyleSettings } from '@xdao/shared';
import { screenCandidate } from '@xdao/shared';
import { videosOff } from '../clips/gate';
import { canWatch } from '../clips/watch';
import { pool } from '../db';
import { checkPerson } from './search';

/** Null on success, otherwise what to tell the operator. */
type Problem = string | null;

async function enqueue(candidateId: number, fields: { kind: string; style?: string; long?: boolean; instruction?: string; clipId?: number; startS?: number; endS?: number; clipStyle?: ClipStyle | null }): Promise<Problem> {
  const { rowCount } = await pool.query(
    `insert into post_jobs (candidate_id, kind, style, long, instruction, clip_id, start_s, end_s, clip_style)
     select c.id, $2, $3, $4, $5, $6, $7, $8, $9::jsonb from candidates c where c.id = $1 and c.status = 'accepted'
     on conflict (candidate_id) where state in ('queued', 'running') do nothing`,
    [candidateId, fields.kind, fields.style ?? null, fields.long ?? null, fields.instruction ?? null, fields.clipId ?? null, fields.startS ?? null, fields.endS ?? null, fields.clipStyle ? JSON.stringify(fields.clipStyle) : null],
  );
  if (rowCount) return null;
  const known = await pool.query('select 1 from candidates where id = $1 and status = $2', [candidateId, 'accepted']);
  return known.rowCount ? 'С этим постом уже идёт работа, дождитесь её конца или отмените.' : 'Герой не найден.';
}

/**
 * The operator takes a hero the filters turned down: too little known, posted about lately, few sources.
 * A story closed because of a minor stays closed, and the age is looked up first when it was never known.
 */
export async function takeHero(candidateId: number): Promise<Problem> {
  const load = async () =>
    (
      await pool.query<{ status: string; reject_reason: string | null; involves_minor: boolean; year_public: number | null; birth_year: number | null; fame_score: number | null }>(
        `select c.status, c.reject_reason, c.fame_score, c.involves_minor, c.year_public, h.birth_year
           from candidates c left join heroes h on h.id = c.hero_id where c.id = $1`,
        [candidateId],
      )
    ).rows[0];
  let c = await load();
  if (!c) return 'Герой не найден.';
  if (c.status === 'accepted') return null;
  // No fame stored: Wikidata was silent then, whatever other reason the hero was turned down for.
  if (c.reject_reason === 'facts_unknown' || c.fame_score === null) {
    if ((await checkPerson(candidateId)) === undefined) return 'Wikidata не отвечает, возраст героя не проверен. Попробуйте через несколько минут.';
    c = (await load())!;
  }
  const verdict = screenCandidate(
    { yearPublic: c.year_public, birthYear: c.birth_year, involvesMinor: c.involves_minor, sourceCount: 2, lastNichePostAt: null },
    { minYear: 0, repeatWindowDays: 0, minSources: 0 },
  );
  if (c.reject_reason === 'minor' || verdict.reason === 'minor') return 'История затрагивает права или безопасность несовершеннолетнего, взять её нельзя.';
  await pool.query(
    `update candidates c set status = 'accepted', fame_score = coalesce((select h.fame_score from heroes h where h.id = c.hero_id), c.fame_score) where c.id = $1`,
    [candidateId],
  );
  return null;
}

/** What the post was written from, with the links. Null when nobody collected it yet. */
export async function loadFacts(candidateId: number): Promise<Dossier | null> {
  const { rows } = await pool.query<{ dossier: Dossier | null }>('select dossier from candidates where id = $1', [candidateId]);
  return rows[0]?.dossier ?? null;
}

export async function loadStyle(nicheId: number): Promise<StyleSettings> {
  const { rows } = await pool.query<{ post_style: StyleSettings['style']; post_long: boolean; own_style: string }>('select post_style, post_long, own_style from niches where id = $1', [nicheId]);
  const row = rows[0]!;
  return { style: row.post_style, long: row.post_long, ownStyle: row.own_style };
}

export async function saveStyle(nicheId: number, s: StyleSettings): Promise<Problem> {
  if (s.style === 'own' && !s.ownStyle.trim()) return 'Сначала опишите свой стиль.';
  await pool.query('update niches set post_style = $2, post_long = $3, own_style = $4 where id = $1', [nicheId, s.style, s.long, s.ownStyle.trim().slice(0, OWN_STYLE_MAX)]);
  return null;
}

export async function askWrite(candidateId: number): Promise<Problem> {
  const { rows } = await pool.query<{ post_style: string; post_long: boolean }>(
    'select n.post_style, n.post_long from candidates c join threads t on t.id = c.thread_id join niches n on n.id = t.niche_id where c.id = $1',
    [candidateId],
  );
  if (!rows[0]) return 'Герой не найден.';
  return enqueue(candidateId, { kind: 'write', style: rows[0].post_style, long: rows[0].post_long });
}

export const askEdit = (candidateId: number, instruction: string): Promise<Problem> => enqueue(candidateId, { kind: 'edit', instruction });

export const askCheck = (candidateId: number): Promise<Problem> => enqueue(candidateId, { kind: 'check' });

/** A fact check for every draft with a clip that has had none. Those with remarks are left: there the text has to be changed first. */
export async function askAllChecks(nicheId: number): Promise<Problem> {
  const { rowCount } = await pool.query(
    `insert into post_jobs (candidate_id, kind)
     select c.id, 'check' from candidates c join threads t on t.id = c.thread_id
      where t.niche_id = $1 and c.status = 'accepted' and c.post_text is not null and not c.post_checked
        and c.posted_at is null and c.hidden_at is null
        and exists (select 1 from clips x where x.candidate_id = c.id and x.verdict = 'ok' and x.file_state = 'ready')
      order by c.written_at desc nulls last, c.id
     on conflict (candidate_id) where state in ('queued', 'running') do nothing`,
    [nicheId],
  );
  return rowCount ? null : 'Сверять нечего: все посты с клипом уже сверены или сверяются.';
}

/**
 * A text for every hero with a clip and without one, in the style chosen now. People who already have a text
 * in another thread are left out: most often it is the same story, and the operator asks for that one by hand.
 */
export async function askAllWrites(nicheId: number): Promise<Problem> {
  const { rowCount } = await pool.query(
    `insert into post_jobs (candidate_id, kind, style, long)
     select c.id, 'write', n.post_style, n.post_long
       from candidates c join threads t on t.id = c.thread_id join niches n on n.id = t.niche_id
      where t.niche_id = $1 and c.status = 'accepted' and c.post_text is null and c.posted_at is null and c.hidden_at is null
        and exists (select 1 from clips x where x.candidate_id = c.id and x.verdict = 'ok' and x.file_state = 'ready')
        and not exists (select 1 from candidates o join threads ot on ot.id = o.thread_id
                         where o.hero_id = c.hero_id and o.thread_id <> c.thread_id and ot.niche_id = t.niche_id and o.status = 'accepted' and (o.post_text is not null or o.posted_at is not null))
      order by c.thread_id desc, c.fame_score desc nulls last, c.id
     on conflict (candidate_id) where state in ('queued', 'running') do nothing`,
    [nicheId],
  );
  return rowCount ? null : 'Писать нечего: у всех героев с клипом текст есть или уже пишется.';
}

/** Takes back the texts and checks nobody has begun. What is under way is finished. */
export async function stopQueue(nicheId: number): Promise<Problem> {
  const { rowCount } = await pool.query(
    `update post_jobs j set state = 'cancelled', finished_at = now()
       from candidates c join threads t on t.id = c.thread_id
      where c.id = j.candidate_id and t.niche_id = $1 and j.state = 'queued' and j.kind in ('write', 'check')`,
    [nicheId],
  );
  return rowCount ? null : 'В очереди уже ничего нет: последние работы дойдут до конца.';
}

/** Another clip instead of the present one, or the first one; from the operator's own video if one is named. Not while the thread itself is looking. */
export async function askClip(candidateId: number, own?: { url: string; startS: number | null; endS: number | null }): Promise<Problem> {
  const video = own ? parseYouTubeId(own.url) : null;
  if (own && !video) return 'Это не ссылка на ролик YouTube.';
  const edges = own && own.startS !== null && own.endS !== null ? { startS: own.startS, endS: own.endS } : null;
  const wrong = edges && trimProblem(edges.startS, edges.endS);
  if (wrong) return wrong;
  const { rowCount } = await pool.query(
    "select 1 from candidates where id = $1 and clip_started_at > now() - interval '1 hour'",
    [candidateId],
  );
  return rowCount ? 'Клип для этого героя как раз ищется.' : enqueue(candidateId, { kind: 'clip', ...(video ? { instruction: video } : {}), ...edges });
}

/** A clip for every hero of the thread nobody has looked for yet. The thread itself looks only for its best known heroes. */
export async function askAllClips(threadId: number): Promise<Problem> {
  const { rows } = await pool.query<{ status: string }>('select status from threads where id = $1', [threadId]);
  if (!rows[0]) return 'Нить не найдена.';
  if (!['done', 'partial', 'failed'].includes(rows[0].status)) return 'Нить ещё работает: дождитесь конца, часть клипов она найдёт сама.';
  const { rowCount } = await pool.query(
    `insert into post_jobs (candidate_id, kind)
     select c.id, 'clip' from candidates c
      where c.thread_id = $1 and c.status = 'accepted' and c.clip_state = 'pending' and (c.clip_started_at is null or c.clip_started_at < now() - interval '1 hour')
        -- With videos switched off only links can be found, and the stretches in them when there is a key for that.
        and not ($2 and coalesce(jsonb_array_length(c.found_videos->'videos'), 0) > 0 and (not $3 or jsonb_path_exists(c.watched, '$.*.moment.startS')))
      order by c.fame_score desc nulls last, c.id
     on conflict (candidate_id) where state in ('queued', 'running') do nothing`,
    [threadId, videosOff(), canWatch()],
  );
  return rowCount ? null : videosOff() ? 'Искать нечего: ролики уже найдены или ищутся для всех героев.' : 'Искать нечего: клипы уже искали или ищут для всех героев.';
}

/** Why this hero cannot take a clip now; asked before a big file is sent. */
export async function clipRefusal(candidateId: number, edges: { startS: number; endS: number } | null): Promise<Problem> {
  const wrong = edges && trimProblem(edges.startS, edges.endS);
  if (wrong) return wrong;
  const { rows } = await pool.query<{ taken: boolean }>(
    `select (clip_started_at is not null and clip_started_at > now() - interval '1 hour')
            or exists (select 1 from post_jobs j where j.candidate_id = c.id and j.state in ('queued', 'running')) as taken
       from candidates c where c.id = $1 and c.status = 'accepted'`,
    [candidateId],
  );
  if (!rows[0]) return 'Герой не найден.';
  return rows[0].taken ? 'С этим героем уже идёт работа, дождитесь её конца или отмените.' : null;
}

/** A clip from a file that has been received, see clips/own.ts. */
export const askOwnClip = (candidateId: number, file: string, edges: { startS: number; endS: number } | null): Promise<Problem> => enqueue(candidateId, { kind: 'clip', instruction: file, ...edges });

export async function askTrim(clipId: number, startS: number, endS: number): Promise<Problem> {
  const problem = trimProblem(startS, endS);
  if (problem) return problem;
  // A clip in the middle of a trim has no look for a moment (the new cut is dressed after it is made). A trim asked
  // for right then takes the look the clip was last given, or that moment would undress it for good. A look that
  // was asked for and never put on (cancelled, refused by ffmpeg) is not one the clip had.
  const { rows } = await pool.query<{ candidate_id: number; style: ClipStyle | null }>(
    `select candidate_id,
            coalesce(style, (select j.clip_style from post_jobs j
                              where j.clip_id = clips.id and j.clip_style is not null
                                and (j.kind = 'trim' and j.state <> 'error' or j.kind = 'style' and j.state = 'done')
                              order by j.id desc limit 1)) as style
       from clips where id = $1 and verdict = 'ok'`,
    [clipId],
  );
  if (!rows[0]) return 'Клип не найден.';
  // The look goes with the request: the new cut is dressed the way the old one was.
  // A look taken off on purpose (the plain one was the last asked for) stays off.
  const look = rows[0].style && !isPlain(rows[0].style) ? rows[0].style : null;
  return enqueue(rows[0].candidate_id, { kind: 'trim', clipId, startS, endS, clipStyle: look });
}

export async function askStyle(clipId: number, style: ClipStyle): Promise<Problem> {
  const { rows } = await pool.query<{ candidate_id: number; niche_id: number; logo_name: string | null }>(
    `select k.candidate_id, n.id as niche_id, n.logo_name
       from clips k join candidates c on c.id = k.candidate_id join threads t on t.id = c.thread_id join niches n on n.id = t.niche_id
      where k.id = $1 and k.verdict = 'ok' and k.file_state = 'ready'`,
    [clipId],
  );
  const row = rows[0];
  if (!row) return 'Файл клипа не найден.';
  if (style.logo !== 'none' && !row.logo_name) return 'Сначала загрузите логотип.';
  const problem = await enqueue(row.candidate_id, { kind: 'style', clipId, clipStyle: style });
  // The next clip starts from this look; where the hero stands in the frame is each clip's own affair.
  if (!problem && !isPlain(style)) await pool.query('update niches set clip_style = $2::jsonb where id = $1', [row.niche_id, JSON.stringify({ ...style, shift: 50 })]);
  return problem;
}

export async function cancelJob(candidateId: number): Promise<void> {
  await pool.query(`update post_jobs set state = 'cancelled', finished_at = now() where candidate_id = $1 and state in ('queued', 'running')`, [candidateId]);
}

async function busy(candidateId: number): Promise<boolean> {
  const { rowCount } = await pool.query(`select 1 from post_jobs where candidate_id = $1 and state in ('queued', 'running') and kind not in ('trim', 'style')`, [candidateId]);
  return Boolean(rowCount);
}

/** The operator's own wording. Checked by code only: numbers and quotes are looked up in the collected facts at once. */
export async function saveText(candidateId: number, text: string): Promise<Problem> {
  if (await busy(candidateId)) return 'С этим постом уже идёт работа, дождитесь её конца или отмените.';
  const { rows } = await pool.query<{ dossier: Dossier | null; post_remarks: Remark[]; post_text: string | null }>(`select dossier, post_remarks, post_text from candidates where id = $1 and status = 'accepted'`, [candidateId]);
  const row = rows[0];
  if (!row) return 'Герой не найден.';
  if (row.post_text === text) return null; // Saved without a change: the remarks and the verdict stay.
  // Remarks about words that are still there stay; the rest have been dealt with.
  const kept = row.post_remarks.filter((r) => r.phrase !== '' && text.includes(r.phrase));
  const source = row.dossier ? material(row.dossier, null) : null;
  // Only numbers: the words of the clip are not at hand here, so a quote from it would be named in vain.
  const fresh = source ? codeRemarks(text, source).filter((r) => r.note.startsWith('В собранных фактах') && !kept.some((k) => r.phrase.includes(k.phrase) || k.phrase.includes(r.phrase))) : [];
  await pool.query(
    `update candidates set post_prev = case when post_text is distinct from $2 then post_text else post_prev end, 
            post_prev_check = case when post_text is distinct from $2 then jsonb_build_object('remarks', post_remarks, 'checked', post_checked) else post_prev_check end,
            post_text = $2, post_remarks = $3::jsonb,
            post_checked = post_checked and post_text = $2
      where id = $1`,
    [candidateId, text, JSON.stringify([...kept, ...fresh])],
  );
  return null;
}

/** Swaps the text with the one before it. Pressed twice it returns to where it was. */
export async function undoText(candidateId: number): Promise<Problem> {
  if (await busy(candidateId)) return 'С этим постом уже идёт работа, дождитесь её конца или отмените.';
  const { rowCount } = await pool.query(
    `update candidates set post_text = post_prev, post_prev = post_text,
            post_remarks = coalesce(post_prev_check -> 'remarks', '[]'::jsonb),
            post_checked = coalesce((post_prev_check ->> 'checked')::boolean, false),
            post_prev_check = jsonb_build_object('remarks', post_remarks, 'checked', post_checked)
      where id = $1 and status = 'accepted' and post_prev is not null`,
    [candidateId],
  );
  return rowCount ? null : 'Прежнего текста нет.';
}

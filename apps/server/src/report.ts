/**
 * A plain-text report of what the system has been doing: accounts, agent tasks, model
 * calls with their errors, threads and the heroes found for them.
 *
 * The dispatcher rewrites logs/report.txt every minute, and "npm run report" prints the
 * same text. It answers "why did this thread find nobody" without reading the windows.
 * Nothing from .env goes into it.
 */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config';
import { pool } from './db';
import { PURPOSE_NAMES } from './llm/purposes';
import { resetIn } from './llm/chain';

export interface ReportData {
  accounts: { handle: string; status: string; note: string | null; lastSeenAt: Date | null }[];
  tasks: { queued: number; running: number; done24h: number; failed24h: number };
  taskErrors: { id: string; kind: string; error: string; finishedAt: Date | null }[];
  posts: { last24h: number; unlabeled: number; gaveUp: number };
  llmTotals: { purpose: string; provider: string; ok: number; quota: number; error: number }[];
  llmCalls: { at: Date; purpose: string; provider: string; status: string; error: string | null }[];
  /** What the operator asked for with the posts, newest first. */
  jobs: { kind: string; state: string; name: string; seconds: number | null; error: string | null; createdAt: Date }[];
  threads: {
    id: number;
    status: string;
    mode: string;
    round: number;
    error: string | null;
    sourceUrl: string | null;
    createdAt: Date;
    startedAt: Date | null;
    deadlineAt: Date | null;
    finishedAt: Date | null;
    plot: string | null;
  }[];
  candidates: {
    threadId: number;
    name: string;
    yearPublic: number | null;
    status: string;
    rejectReason: string | null;
    fame: number | null;
    round: number;
    period: string | null;
    clipState: string;
    clipNote: string | null;
  }[];
}

const JOB_KIND: Record<string, string> = { write: 'написать', edit: 'поправить', trim: 'обрезать', check: 'сверить факты', clip: 'найти клип' };
const JOB_STATE: Record<string, string> = { queued: 'ждёт', running: 'идёт', done: 'готово', error: 'не вышло', cancelled: 'отменено' };

const THREAD_STATUS: Record<string, string> = {
  queued: 'в очереди',
  analyzing: 'разбор сюжета',
  searching: 'поиск героев',
  filtering: 'отсев',
  clipping: 'поиск клипов',
  done: 'готова',
  partial: 'готова частично',
  failed: 'остановлена',
};

const LLM_STATUS: Record<string, string> = { ok: 'ответил', quota: 'лимит', error: 'ошибка' };

const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

function clock(timeZone: string): (at: Date | null) => string {
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat('ru-RU', { timeZone, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    // An unknown zone name in .env must not cost the whole report.
    fmt = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  return (at) => (at ? fmt.format(at).replace(',', '') : '—');
}

/** Turns the collected rows into the text of the report. No database here, so it can be tested. */
export function formatReport(data: ReportData, now: Date, timeZone: string): string {
  const at = clock(timeZone);
  const out: string[] = [];
  out.push(`Отчёт X DAO · ${at(now)} · время в поясе ${timeZone}`);

  out.push('', '== Аккаунты X ==');
  if (data.accounts.length === 0) out.push('нет');
  for (const a of data.accounts) {
    out.push(`@${a.handle} · ${a.status} · последний раз работал: ${at(a.lastSeenAt)}${a.note ? ` · ${oneLine(a.note, 200)}` : ''}`);
  }

  out.push('', '== Задания агентам ==');
  out.push(`ждёт ${data.tasks.queued}, выполняется ${data.tasks.running}; за 24 ч готово ${data.tasks.done24h}, не удалось ${data.tasks.failed24h}`);
  for (const t of data.taskErrors) out.push(`  задание ${t.id} (${t.kind}) · ${at(t.finishedAt)} · ${oneLine(t.error, 300)}`);

  out.push('', '== Посты ==');
  out.push(
    `собрано за 24 ч ${data.posts.last24h}; ждёт разметки ${data.posts.unlabeled}${data.posts.gaveUp > 0 ? `; не удалось разметить ${data.posts.gaveUp}` : ''}`,
  );

  out.push('', '== Вызовы ИИ за 24 ч ==');
  if (data.llmTotals.length === 0) out.push('не было');
  for (const l of data.llmTotals) {
    out.push(`${PURPOSE_NAMES[l.purpose] ?? l.purpose} · ${l.provider}: ответил ${l.ok}, лимит ${l.quota}, ошибка ${l.error}`);
  }
  if (data.llmCalls.length > 0) {
    out.push('', `последние вызовы (${data.llmCalls.length}), новые сверху:`);
    for (const c of data.llmCalls) {
      // A used-up quota is an ordinary thing and always says the same: only when it comes back matters.
      const back = c.status === 'quota' && c.error ? resetIn(c.error) : null;
      const why = back !== null ? ` · вернётся через ${Math.max(1, Math.round(back / 3_600_000))} ч` : c.error ? ` · ${oneLine(c.error, 500)}` : '';
      out.push(`  ${at(c.at)} · ${PURPOSE_NAMES[c.purpose] ?? c.purpose} · ${c.provider} · ${LLM_STATUS[c.status] ?? c.status}${why}`);
    }
  }

  out.push('', '== Работа с постами за 24 ч ==');
  if (data.jobs.length === 0) out.push('не было');
  for (const j of data.jobs) {
    out.push(`${at(j.createdAt)} · ${JOB_KIND[j.kind] ?? j.kind} · ${j.name} · ${JOB_STATE[j.state] ?? j.state}${j.seconds === null ? '' : ` за ${j.seconds} с`}${j.error ? ` · ${oneLine(j.error, 300)}` : ''}`);
  }

  out.push('', `== Нити (последние ${data.threads.length}) ==`);
  if (data.threads.length === 0) out.push('нет');
  for (const t of data.threads) {
    const heroes = data.candidates.filter((c) => c.threadId === t.id);
    const accepted = heroes.filter((c) => c.status === 'accepted').length;
    out.push('', `нить ${t.id} · ${THREAD_STATUS[t.status] ?? t.status} · ${t.mode} · раунд ${t.round} · героев найдено ${heroes.length}, годных ${accepted}`);
    out.push(`  создана ${at(t.createdAt)} · старт ${at(t.startedAt)} · срок ${at(t.deadlineAt)} · конец ${at(t.finishedAt)}`);
    if (t.sourceUrl) out.push(`  пост: ${t.sourceUrl}`);
    if (t.plot) out.push(`  сюжет: ${oneLine(t.plot, 300)}`);
    if (t.error) out.push(`  причина остановки: ${oneLine(t.error, 300)}`);
    for (const c of heroes) {
      const verdict = c.status === 'accepted' ? 'годен' : c.status === 'manual' ? `на ручную проверку: ${c.rejectReason ?? '?'}` : `отсеян: ${c.rejectReason ?? '?'}`;
      const clip = c.status === 'accepted' ? ` · клип: ${c.clipState}${c.clipNote ? ` (${oneLine(c.clipNote, 160)})` : ''}` : '';
      out.push(
        `  - ${c.name}${c.yearPublic ? ` (${c.yearPublic})` : ''} · ${verdict} · известность ${c.fame ?? '—'} · раунд ${c.round}${c.period ? `, ${c.period}` : ''}${clip}`,
      );
    }
  }
  return `${out.join('\n')}\n`;
}

const LAST_LLM_CALLS = 40;
const LAST_THREADS = 10;

export async function collectReport(): Promise<ReportData> {
  const accounts = await pool.query<{ handle: string; status: string; note: string | null; last_seen_at: Date | null }>(
    `select handle, status, note, last_seen_at from accounts order by (status = 'active') desc, handle`,
  );
  const tasks = await pool.query<{ queued: number; running: number; done24h: number; failed24h: number }>(
    `select count(*) filter (where status = 'queued')::int  as queued,
            count(*) filter (where status = 'running')::int as running,
            count(*) filter (where status = 'done'   and finished_at > now() - interval '24 hours')::int as done24h,
            count(*) filter (where status = 'failed' and finished_at > now() - interval '24 hours')::int as failed24h
       from collect_tasks`,
  );
  const taskErrors = await pool.query<{ id: string; kind: string; error: string; finished_at: Date | null }>(
    `select id::text as id, kind, error, finished_at from collect_tasks
      where status = 'failed' and error is not null
      order by id desc limit 5`,
  );
  const posts = await pool.query<{ last24h: number; unlabeled: number; gave_up: number }>(
    `select
       (select count(*)::int from x_posts where first_seen_at > now() - interval '24 hours') as last24h,
       (select count(*)::int from x_posts where origin = 'feed' and labeled_at is null and text <> '' and label_attempts < 3) as unlabeled,
       (select count(*)::int from x_posts where origin = 'feed' and labeled_at is null and text <> '' and label_attempts >= 3) as gave_up`,
  );
  const llmTotals = await pool.query<{ purpose: string; provider: string; ok: number; quota: number; error: number }>(
    `select purpose, provider,
            count(*) filter (where status = 'ok')::int    as ok,
            count(*) filter (where status = 'quota')::int as quota,
            count(*) filter (where status not in ('ok', 'quota'))::int as error
       from llm_calls
      where created_at > now() - interval '24 hours'
      group by purpose, provider
      order by purpose, provider`,
  );
  const llmCalls = await pool.query<{ created_at: Date; purpose: string; provider: string; status: string; error: string | null }>(
    `select created_at, purpose, provider, status, error from llm_calls order by id desc limit $1`,
    [LAST_LLM_CALLS],
  );
  const jobs = await pool.query<{ kind: string; state: string; name: string; seconds: number | null; error: string | null; created_at: Date }>(
    `select j.kind, j.state, c.name, round(extract(epoch from j.finished_at - j.started_at))::int as seconds, j.error, j.created_at
       from post_jobs j join candidates c on c.id = j.candidate_id
      where j.created_at > now() - interval '24 hours'
      order by j.id desc limit 30`,
  );
  const threads = await pool.query<{
    id: number;
    status: string;
    mode: string;
    round: number;
    error: string | null;
    source_url: string | null;
    created_at: Date;
    started_at: Date | null;
    deadline_at: Date | null;
    finished_at: Date | null;
    plot: string | null;
  }>(
    `select t.id, t.status, t.mode, t.round, t.error, t.source_url,
            t.created_at, t.started_at, t.deadline_at, t.finished_at, a.plot
       from threads t
       left join plot_analyses a on a.thread_id = t.id
      order by t.id desc limit $1`,
    [LAST_THREADS],
  );
  const candidates = await pool.query<{
    thread_id: number;
    name: string;
    year_public: number | null;
    status: string;
    reject_reason: string | null;
    fame_score: string | null;
    round: number;
    period: string | null;
    clip_state: string;
    clip_note: string | null;
  }>(
    `select thread_id, name, year_public, status, reject_reason, fame_score, round, period, clip_state, clip_note
       from candidates
      where thread_id = any ($1::int[])
      order by thread_id desc, (status = 'accepted') desc, id`,
    [threads.rows.map((t) => t.id)],
  );

  return {
    accounts: accounts.rows.map((a) => ({ handle: a.handle, status: a.status, note: a.note, lastSeenAt: a.last_seen_at })),
    tasks: tasks.rows[0] ?? { queued: 0, running: 0, done24h: 0, failed24h: 0 },
    taskErrors: taskErrors.rows.map((t) => ({ id: t.id, kind: t.kind, error: t.error, finishedAt: t.finished_at })),
    posts: { last24h: posts.rows[0]?.last24h ?? 0, unlabeled: posts.rows[0]?.unlabeled ?? 0, gaveUp: posts.rows[0]?.gave_up ?? 0 },
    llmTotals: llmTotals.rows,
    llmCalls: llmCalls.rows.map((c) => ({ at: c.created_at, purpose: c.purpose, provider: c.provider, status: c.status, error: c.error })),
    jobs: jobs.rows.map((j) => ({ kind: j.kind, state: j.state, name: j.name, seconds: j.seconds, error: j.error, createdAt: j.created_at })),
    threads: threads.rows.map((t) => ({
      id: t.id,
      status: t.status,
      mode: t.mode,
      round: t.round,
      error: t.error,
      sourceUrl: t.source_url,
      createdAt: t.created_at,
      startedAt: t.started_at,
      deadlineAt: t.deadline_at,
      finishedAt: t.finished_at,
      plot: t.plot,
    })),
    candidates: candidates.rows.map((c) => ({
      threadId: c.thread_id,
      name: c.name,
      yearPublic: c.year_public,
      status: c.status,
      rejectReason: c.reject_reason,
      fame: c.fame_score === null ? null : Number(c.fame_score),
      round: c.round,
      period: c.period,
      clipState: c.clip_state,
      clipNote: c.clip_note,
    })),
  };
}

export async function buildReport(): Promise<string> {
  return formatReport(await collectReport(), new Date(), config.reportTimeZone);
}

/** Writes the report next to the logs and returns its text. The file is replaced in one step. */
export async function writeReportFile(): Promise<string> {
  const text = await buildReport();
  mkdirSync(config.logsDir, { recursive: true });
  const file = join(config.logsDir, 'report.txt');
  const draft = `${file}.tmp`;
  writeFileSync(draft, text, 'utf8');
  renameSync(draft, file);
  return text;
}

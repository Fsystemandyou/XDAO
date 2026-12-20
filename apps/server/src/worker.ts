/**
 * Dispatcher: once a minute decides which sources to read and which posts to
 * re-measure, and queues that work for collector agents.
 *   npm run worker
 * Run one copy. A second copy notices the first and exits.
 *
 * Everything printed here also goes to logs/worker.log, and once a minute the state of
 * threads, heroes and model calls is written to logs/report.txt.
 */
import { backupWhenDue, isCopy } from './backup';
import type { PoolClient } from 'pg';
import { config } from './config';
import { pool } from './db';
import { DISPATCHER_LOCK } from './feed';
import { sweepLeftovers } from './leftovers';
import { sweepOwn } from './clips/own';
import { logToFile } from './logfile';
import { sendCopies } from './offsite';
import { writeReportFile } from './report';
import { llmConfigured, llmDescription, recallQuotas } from './llm';
import { runClips, runQueuedThreads, runSearchingThreads } from './threads/runner';
import { migrate } from './migrate';
import { labelPending } from './collect/labeler';
import { readByLinks, readForThreads } from './collect/bylink';
import { watchNext } from './clips/watching';
import { sweepInbox } from './collect/inbox';
import { retellHits } from './collect/reteller';
import { planNiche } from './collect/planner';
import { requeueStaleTasks, retireUnclaimed } from './collect/tasks';
import { judgeMentions, planXChecks } from './collect/xcheck';
import { noticeRepeats } from './collect/repeats';
import { markLostFiles, retryClipFiles } from './clips/cutter';
import { forgetUnfinished } from './clips/finder';
import { runPostJobs } from './threads/writer';
import { measureYouTube } from './enrich/youtube';
import { settleUnknown } from './threads/search';
import { runAnalyses } from './ours/analyst';
import { readOwnAccounts } from './ours/reader';
import { enrichPendingHeroes } from './enrich/wikidata';

const TICK_MS = 60_000;
/** How often the inbox folder is looked into. */
const INBOX_MS = 2000;

logToFile(config.logsDir, 'worker');

let stopping = false;
/** New posts have come in: the next tick starts now, so that they are labelled without waiting out the minute. */
let newPosts = false;
const log = (msg: string) => console.log(`${new Date().toISOString()} [dispatcher] ${msg}`);

/** The report is a convenience: a failure is said once, not every minute, and never stops the work. */
let reportTrouble = '';
async function refreshReport(): Promise<void> {
  try {
    await writeReportFile();
    reportTrouble = '';
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message !== reportTrouble) log(`отчёт logs/report.txt не записан: ${message}`);
    reportTrouble = message;
  }
}

/** One line about what is waiting, so that a quiet window can be told from a stuck one. */
async function statusLine(): Promise<string> {
  const { rows } = await pool.query<{
    agents: number;
    queued: number;
    running: number;
    next_min: number | null;
    unlabeled: number;
    gave_up: number;
    threads: number;
  }>(
    `select
       (select count(*)::int from accounts where status = 'active') as agents,
       (select count(*)::int from collect_tasks where status = 'queued') as queued,
       (select count(*)::int from collect_tasks where status = 'running') as running,
       (select ceil(extract(epoch from min(coalesce(last_planned_at + make_interval(mins => interval_minutes), now()) - now())) / 60)::int
          from sources where active) as next_min,
       (select count(*)::int from x_posts where origin = 'feed' and labeled_at is null and text <> '' and label_attempts < 3) as unlabeled,
       (select count(*)::int from x_posts where origin = 'feed' and labeled_at is null and text <> '' and label_attempts >= 3) as gave_up,
       (select count(*)::int from threads where status not in ('done', 'partial', 'failed')) as threads`,
  );
  const s = rows[0]!;
  const next = s.next_min === null ? 'источников нет' : s.next_min <= 0 ? 'ближайшее чтение источника сейчас' : `ближайшее чтение источника через ${s.next_min} мин`;
  const parts = [
    `рабочих аккаунтов ${s.agents}`,
    `заданий ждёт ${s.queued}, выполняется ${s.running}`,
    next,
    `постов ждёт разметки ${s.unlabeled}`,
    `нитей в работе ${s.threads}`,
  ];
  if (s.gave_up > 0) parts.push(`не удалось разметить ${s.gave_up}`);
  return `состояние: ${parts.join('; ')}`;
}

const SWEEP_EVERY_MS = 3_600_000;
let sweptAt = Date.now();

/** One step of the round. Its trouble is said and the round goes on: a failed step must not leave the copy of the database unmade. */
async function step(name: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (err) {
    log(`${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function tick(): Promise<void> {
  await step('задания сбора', async () => {
    const stale = await requeueStaleTasks();
    if (stale > 0) log(`вернул в очередь зависших заданий: ${stale}`);
    const retired = await retireUnclaimed();
    if (retired > 0) log(`снял заданий сбора, которые некому выполнять: ${retired}`);
  });

  const niches = await pool.query<{ id: number; slug: string; window_hours: number; min_views: string }>(
    'select id, slug, window_hours, min_views from niches order by id',
  );
  for (const n of niches.rows) {
    await step(`${n.slug}: план сбора`, async () => {
      const plan = await planNiche({ id: n.id, windowHours: n.window_hours, minViews: Number(n.min_views) });
      if (plan.sourceReads > 0 || plan.remeasureTasks > 0) {
        log(`${n.slug}: чтений источников ${plan.sourceReads}, заданий на перемер ${plan.remeasureTasks}`);
      }

      const searches = await planXChecks(n.id);
      if (searches > 0) log(`${n.slug}: поисков в X поставлено ${searches}`);
      const repeats = await noticeRepeats(n.id);
      if (repeats > 0) log(`${n.slug}: постов, где уже есть наши герои: ${repeats}, ИИ сверит, та же ли это история`);
    });

    if (!llmConfigured()) continue;
    try {
      const labels = await labelPending(n.id);
      if (labels.labeled > 0) log(`${n.slug}: размечено постов ${labels.labeled}`);
      if (labels.quotaHit) log(`${n.slug}: лимит ИИ исчерпан, разметка продолжится позже`);
    } catch (err) {
      // Labelling trouble must not stop planning for the other niches.
      log(`${n.slug}: разметка не удалась: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      const retold = await retellHits(n.id);
      if (retold.retold > 0) log(`${n.slug}: пересказано залётов ${retold.retold}`);
    } catch (err) {
      log(`${n.slug}: пересказ не удался: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (llmConfigured()) {
    try {
      const judged = await judgeMentions();
      if (judged.judged > 0) log(`проверка в X: разобрано постов ${judged.judged}, про ту же историю ${judged.same}`);
    } catch (err) {
      log(`проверка в X не удалась: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  try {
    const copy = await backupWhenDue();
    if (copy) log(`копия базы: ${copy.name}, ${(copy.bytes / 1_048_576).toFixed(1)} МБ`);
  } catch (err) {
    log(`копия базы не сделана, попробую через час: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const sent = await sendCopies(config.backupDir, config.backupGitUrl, isCopy);
    if (sent) log(`копии базы отправлены в закрытый репозиторий: ${sent}`);
  } catch (err) {
    log(`копии базы не отправлены, попробую через час: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Not only at the start: a dispatcher may work for months, and a video given from a computer weighs up to two gigabytes.
  if (Date.now() - sweptAt > SWEEP_EVERY_MS) {
    sweptAt = Date.now();
    await step('уборка', async () => {
      const swept = await sweepLeftovers();
      await sweepOwn();
      if (swept) log(`убрал временные папки прерванных работ: ${swept}`);
    });
  }

  // New heroes found by labelling get their Wikidata facts: birth year, photo, fame.
  await step('герои', async () => {
    const heroes = await enrichPendingHeroes();
    if (heroes.checked > 0) log(`герои: проверено в Wikidata ${heroes.checked}, найдено ${heroes.linked}`);
  });
  await step('нити', async () => {
    const settled = await settleUnknown();
    if (settled.accepted + settled.rejected > 0) log(`нити: проверены герои, по которым молчала Wikidata: годных ${settled.accepted}, отсеяно ${settled.rejected}`);
  });
}

/** Whatever waits for YouTube. Apart from the rest: its slow line must not hold up the labelling of new posts. */
async function youtubePass(): Promise<{ wait: boolean }> {
  const files = await retryClipFiles();
  if (files.ready > 0 || files.failed > 0) log(`файлы клипов: готово ${files.ready}, не получилось ${files.failed}`);
  const measured = await measureYouTube();
  if (measured > 0) log(`герои: просмотры на YouTube посмотрены у ${measured}`);
  return { wait: true };
}

/** Works until told to stop; after trouble or a used-up quota it waits a minute instead of knocking every few seconds. */
async function loop(name: string, pauseMs: number, work: () => Promise<{ wait: boolean }>): Promise<void> {
  while (!stopping) {
    let wait = false;
    try {
      ({ wait } = await work());
    } catch (err) {
      // One bad pass (database restart, network drop) must not stop the dispatcher.
      log(`${name}: ${err instanceof Error ? err.message : String(err)}`);
      wait = true;
    }
    for (let waited = 0; waited < (wait ? TICK_MS : pauseMs) && !stopping; waited += 500) {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

/** Posts an outside collector left in the inbox folder. Needs no model, so labelling never holds it up. */
async function inboxPass(): Promise<{ wait: boolean }> {
  const inbox = await sweepInbox();
  if (inbox.files > 0) {
    log(`входящие: файлов ${inbox.files}, новых постов ${inbox.created}, замеров ${inbox.measured}` + (inbox.skipped ? `, пропущено ${inbox.skipped}` : ''));
  }
  if (inbox.created > 0) newPosts = true;
  return { wait: false };
}

/** Залёты and posts close to it, read again by their links. */
async function linksPass(): Promise<{ wait: boolean }> {
  const r = await readByLinks(() => stopping);
  if (r.read > 0 || r.gone > 0) {
    log(`по ссылкам: перечитано ${r.read}, замеров ${r.measured}, дополнено текстов ${r.texts}, картинок ${r.pictures}` + (r.gone ? `, недоступно ${r.gone}` : ''));
  }
  if (r.trouble) log(`по ссылкам: сервис чтения не ответил как надо (${r.trouble}), попробую через полчаса`);
  if (r.texts > 0) newPosts = true;
  return { wait: true };
}

/** The team's own accounts: followers and the counts of their posts. A new account is read within seconds. */
async function ownPass(): Promise<{ wait: boolean }> {
  for (const line of await readOwnAccounts(() => stopping)) log(`наши аккаунты: ${line}`);
  return { wait: false };
}

/** The times of the stretch for the heroes nobody has watched the videos of yet. */
async function watchingPass(): Promise<{ wait: boolean }> {
  while (!stopping && (await watchNext(log))) { /* the next hero */ }
  return { wait: false };
}

/** A thread asked for by a link starts as soon as its post is read, without waiting for a file or an agent. */
async function wantedPass(): Promise<{ wait: boolean }> {
  const read = await readForThreads();
  if (read > 0) {
    log(`по ссылкам: прочитано постов для новых нитей: ${read}`);
    newPosts = true;
  }
  return { wait: false };
}

/** Takes queued threads and searches for their heroes. Clips are looked for beside it, see runClips. */
async function threadsPass(): Promise<{ wait: boolean }> {
  const threads = await runQueuedThreads();
  if (threads.analyzed > 0 || threads.failed > 0) log(`нити: сюжет разобран ${threads.analyzed}, остановлено ${threads.failed}`);
  if (threads.quotaHit) log('нити: лимит ИИ исчерпан, продолжу позже');

  const search = await runSearchingThreads();
  if (search.rounds > 0 || search.finished > 0) log(`нити: раундов поиска ${search.rounds}, завершено нитей ${search.finished}`);
  if (search.quotaHit) log('нити: поиск ждёт обновления лимита ИИ');
  return { wait: threads.quotaHit || search.quotaHit };
}

/**
 * Work that was cut off when the dispatcher was closed or killed and that nothing else would pick up:
 * a clip that was found but whose file was not finished, and the temp folders of such work.
 */
async function pickUpUnfinished(): Promise<void> {
  const swept = await sweepLeftovers();
  await sweepOwn();
  if (swept) log(`убрал временные папки прерванных работ: ${swept}`);
  // Marked as failed, the file is made by the ordinary retry.
  const clips = await pool.query(`update clips set file_state = 'error' where verdict = 'ok' and file_state = 'none' and start_s is not null and end_s is not null`);
  await pool.query(
    `update candidates c set clip_state = 'found', clip_note = null
      where c.clip_state = 'pending' and exists (select 1 from clips k where k.candidate_id = c.id and k.verdict = 'ok')`,
  );
  if (clips.rowCount) log(`продолжаю прерванное: файлов клипов ${clips.rowCount}`);
  const lost = await markLostFiles();
  if (lost) log(`в базе есть клипы, файлов которых нет на диске: ${lost}. Помечены как несделанные`);
}

let lockClient: PoolClient | null = null;

/**
 * Makes sure that this is the only dispatcher. The lock lives as long as its connection, so a crashed
 * dispatcher frees it by itself; and when the database is restarted, the lock has to be taken anew.
 */
async function takeLock(): Promise<boolean> {
  if (lockClient) return true;
  const client = await pool.connect();
  client.on('error', (err) => {
    log(`соединение с базой оборвалось, возьму новое: ${err.message}`);
    if (lockClient !== client) return;
    lockClient = null;
    client.release(true);
  });
  const got = await client.query<{ locked: boolean }>('select pg_try_advisory_lock($1) as locked', [DISPATCHER_LOCK]).catch((err: unknown) => {
    client.release(true);
    throw err;
  });
  if (!got.rows[0]?.locked) {
    client.removeAllListeners('error');
    client.release();
    return false;
  }
  lockClient = client;
  return true;
}

async function main(): Promise<void> {
  await migrate();

  if (!(await takeLock())) {
    log('другой диспетчер уже работает, выхожу');
    return;
  }

  log(llmConfigured() ? `запущен, ИИ включён (${llmDescription()})` : `запущен, ИИ выключен (${llmDescription()})`);
  await pickUpUnfinished();
  await recallQuotas().catch((err: unknown) => log(`лимиты ИИ не прочитаны: ${err instanceof Error ? err.message : String(err)}`));
  const stop = () => {
    stopping = true;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  // What the operator waits for goes beside the ticks, not in turn with them: reading sources and
  // labelling can take minutes, and so can a thread.
  const beside = [loop('входящие', INBOX_MS, inboxPass), loop('по ссылкам', TICK_MS, linksPass), loop('посты для нитей', INBOX_MS, wantedPass), loop('наши аккаунты', 5000, ownPass), loop('ролики', TICK_MS, youtubePass), loop('таймкоды', 5000, watchingPass)];
  await forgetUnfinished();
  if (llmConfigured()) beside.push(runPostJobs(() => stopping), runAnalyses(() => stopping), loop('нити', 3000, threadsPass), runClips(() => stopping, log));

  let ticks = 0;
  while (!stopping) {
    try {
      if (!(await takeLock())) {
        log('работу взял другой диспетчер, останавливаюсь');
        stopping = true;
        break;
      }
      newPosts = false;
      await tick();
      // At the start and then every five minutes.
      if (ticks++ % 5 === 0) log(await statusLine());
    } catch (err) {
      // One bad tick (database restart, network drop) must not stop the dispatcher.
      log(`ошибка: ${err instanceof Error ? err.message : String(err)}`);
    }
    await refreshReport();
    for (let waited = 0; waited < TICK_MS && !stopping && !newPosts; waited += 1000) {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  await Promise.allSettled(beside);
  // Closed with its connection; the cast is for the compiler, which does not see takeLock change it.
  (lockClient as PoolClient | null)?.release(true);
  log('остановлен');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
    // The loops, if they are going, stop asking a pool that is about to be closed.
    stopping = true;
    // A failure while starting (the database restarted in that very second) leaves the lock's connection out and,
    // perhaps, the loops already going: pool.end() would wait for them for ever, and the dispatcher would stand
    // "running", doing nothing and holding the lock, so that the keeper never starts another. It goes out by itself.
    (lockClient as PoolClient | null)?.release(true);
    setTimeout(() => process.exit(1), 5000);
  })
  .finally(() => pool.end());

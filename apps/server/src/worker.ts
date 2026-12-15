/**
 * Dispatcher: once a minute decides which sources to read and which posts to
 * re-measure, and queues that work for collector agents.
 *   npm run worker
 * Run one copy. A second copy notices the first and exits.
 *
 * Everything printed here also goes to logs/worker.log, and once a minute the state of
 * threads, heroes and model calls is written to logs/report.txt.
 */
import { config } from './config';
import { pool } from './db';
import { logToFile } from './logfile';
import { writeReportFile } from './report';
import { llmConfigured, llmDescription } from './llm';
import { runClippingThreads, runQueuedThreads, runSearchingThreads } from './threads/runner';
import { migrate } from './migrate';
import { labelPending } from './collect/labeler';
import { planNiche } from './collect/planner';
import { requeueStaleTasks } from './collect/tasks';
import { judgeMentions, planXChecks } from './collect/xcheck';
import { retryClipFiles } from './clips/cutter';
import { writePostTexts } from './threads/posttext';
import { enrichPendingHeroes } from './enrich/wikidata';

const TICK_MS = 60_000;
/** Arbitrary constant: the advisory lock that marks "a dispatcher is running". */
const DISPATCHER_LOCK = 7411001;

logToFile(config.logsDir, 'worker');

let stopping = false;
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

async function tick(): Promise<void> {
  const stale = await requeueStaleTasks();
  if (stale > 0) log(`вернул в очередь зависших заданий: ${stale}`);

  const niches = await pool.query<{ id: number; slug: string; window_hours: number; min_views: string }>(
    'select id, slug, window_hours, min_views from niches order by id',
  );
  for (const n of niches.rows) {
    const plan = await planNiche({ id: n.id, windowHours: n.window_hours, minViews: Number(n.min_views) });
    if (plan.sourceReads > 0 || plan.remeasureTasks > 0) {
      log(`${n.slug}: чтений источников ${plan.sourceReads}, заданий на перемер ${plan.remeasureTasks}`);
    }

    const searches = await planXChecks(n.id);
    if (searches > 0) log(`${n.slug}: поисков в X поставлено ${searches}`);

    if (!llmConfigured()) continue;
    try {
      const labels = await labelPending(n.id);
      if (labels.labeled > 0) log(`${n.slug}: размечено постов ${labels.labeled}`);
      if (labels.quotaHit) log(`${n.slug}: лимит ИИ исчерпан, разметка продолжится позже`);
    } catch (err) {
      // Labelling trouble must not stop planning for the other niches.
      log(`${n.slug}: разметка не удалась: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (llmConfigured()) {
    const threads = await runQueuedThreads();
    if (threads.analyzed > 0 || threads.failed > 0) log(`нити: сюжет разобран ${threads.analyzed}, остановлено ${threads.failed}`);
    if (threads.quotaHit) log('нити: лимит ИИ исчерпан, продолжу позже');

    const search = await runSearchingThreads();
    if (search.rounds > 0 || search.finished > 0) log(`нити: раундов поиска ${search.rounds}, завершено нитей ${search.finished}`);
    if (search.quotaHit) log('нити: поиск ждёт обновления лимита ИИ');

    const clips = await runClippingThreads();
    if (clips.clips > 0 || clips.finished > 0) log(`нити: проверено героев на клипы ${clips.clips}, завершено нитей ${clips.finished}`);
    if (clips.quotaHit) log('нити: клипы ждут обновления лимита ИИ');

    // Each of the next two is useful on its own: trouble in one must not stop the tick.
    try {
      const judged = await judgeMentions();
      if (judged.judged > 0) log(`проверка в X: разобрано постов ${judged.judged}, про ту же историю ${judged.same}`);
      const texts = await writePostTexts();
      if (texts.written > 0) log(`тексты постов: написано ${texts.written}`);
    } catch (err) {
      log(`проверка в X или тексты не удались: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const files = await retryClipFiles();
  if (files.ready > 0 || files.failed > 0) log(`файлы клипов: готово ${files.ready}, не получилось ${files.failed}`);

  // New heroes found by labelling get their Wikidata facts: birth year, photo, fame.
  const heroes = await enrichPendingHeroes();
  if (heroes.checked > 0) log(`герои: проверено в Wikidata ${heroes.checked}, найдено ${heroes.linked}`);
}

async function main(): Promise<void> {
  await migrate();

  // The lock lives as long as this connection, so a crashed dispatcher frees it by itself.
  const lockClient = await pool.connect();
  const got = await lockClient.query<{ locked: boolean }>('select pg_try_advisory_lock($1) as locked', [DISPATCHER_LOCK]);
  if (!got.rows[0]?.locked) {
    log('другой диспетчер уже работает, выхожу');
    lockClient.release();
    return;
  }

  log(llmConfigured() ? `запущен, ИИ включён (${llmDescription()})` : `запущен, ИИ выключен (${llmDescription()})`);
  const stop = () => {
    stopping = true;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  let ticks = 0;
  while (!stopping) {
    try {
      await tick();
      // At the start and then every five minutes.
      if (ticks++ % 5 === 0) log(await statusLine());
    } catch (err) {
      // One bad tick (database restart, network drop) must not stop the dispatcher.
      log(`ошибка: ${err instanceof Error ? err.message : String(err)}`);
    }
    await refreshReport();
    for (let waited = 0; waited < TICK_MS && !stopping; waited += 1000) {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  lockClient.release();
  log('остановлен');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());

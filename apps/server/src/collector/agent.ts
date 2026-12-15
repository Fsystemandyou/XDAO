/**
 * Collector agents: one browser profile per account, each taking tasks from the queue.
 *   npm run agent                 - all accounts with status "active"
 *   npm run agent -- handle1 ...  - only the named accounts
 *
 * An agent reads pages the way a signed-in person would see them and stops the
 * moment X asks for a login or shows a check. It never tries to get past either.
 *
 * Everything printed here also goes to logs/agent.log.
 */
import { mkdirSync } from 'node:fs';
import { sourceUrl, xSearchUrl, type AccountStatus, type RawPost } from '@xdao/shared';
import { chromium, type Page } from 'playwright';
import { ingestPosts } from '../collect/ingest';
import { claimTask, completeTask, failTask, releaseTask, type ClaimedTask } from '../collect/tasks';
import { recordSearch } from '../collect/xcheck';
import { config } from '../config';
import { pool } from '../db';
import { logToFile } from '../logfile';
import { migrate } from '../migrate';
import { parseChannel, profileDirFor } from './browser';
import { readPosts, sessionState, SELECTORS, type SessionState } from './extract';

logToFile(config.logsDir, 'agent');

const IDLE_PAUSE_MS = 30_000;
const SCROLL_PAUSE_MS = 1_500;
/** Pause between two post pages opened in a row to read their views. */
const POST_PAGE_PAUSE_MS = 5_000;
const NAV_TIMEOUT_MS = 30_000;

let stopping = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Sleeps in one-second steps so a stop request is noticed quickly. */
async function pause(ms: number): Promise<void> {
  for (let waited = 0; waited < ms && !stopping; waited += 1000) await sleep(Math.min(1000, ms - waited));
}

interface Account {
  id: number;
  nicheId: number;
  handle: string;
}

/** Raised when the page shows that the account can no longer work. */
class SessionStopped extends Error {
  constructor(readonly state: Exclude<SessionState, 'ok'>) {
    super(`session ${state}`);
  }
}

const STOP_NOTES: Record<Exclude<SessionState, 'ok'>, { status: AccountStatus; note: string }> = {
  logged_out: { status: 'logged_out', note: 'X просит войти в аккаунт.' },
  limited: { status: 'limited', note: 'X показал проверку или ограничил аккаунт.' },
  suspended: { status: 'limited', note: 'X заблокировал этот аккаунт (suspended). Сбор с него не ведётся; подключите другой аккаунт.' },
  unknown: { status: 'limited', note: 'Страница X не распознана: это не лента и не форма входа. Проверьте аккаунт вручную.' },
};

async function markStopped(account: Account, state: Exclude<SessionState, 'ok'>): Promise<void> {
  const { status, note } = STOP_NOTES[state];
  await pool.query(
    `update accounts set status = $2, note = $3, status_changed_at = now() where id = $1 and status = 'active'`,
    [account.id, status, note],
  );
}

async function currentStatus(accountId: number): Promise<AccountStatus | null> {
  const { rows } = await pool.query<{ status: AccountStatus }>('select status from accounts where id = $1', [accountId]);
  return rows[0]?.status ?? null;
}

async function open(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
  const state = await sessionState(page);
  if (state !== 'ok') throw new SessionStopped(state);
}

/** Opens a page of posts (a source or a search) and reads them while scrolling a fixed number of screens. */
async function readSource(page: Page, url: string, screens = config.agentScrollScreens): Promise<RawPost[]> {
  await open(page, url);
  // An empty source is normal: wait for the first post but do not fail without one.
  await page.locator(SELECTORS.post).first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined);

  const seen = new Map<string, RawPost>();
  for (let screen = 0; screen < screens && !stopping; screen++) {
    for (const post of await readPosts(page)) seen.set(post.id, post);
    await page.mouse.wheel(0, 2400);
    await sleep(SCROLL_PAUSE_MS);
  }
  for (const post of await readPosts(page)) seen.set(post.id, post);
  return [...seen.values()];
}

/** Opens each post's own page and reads its counters: the view count is shown only there. */
async function remeasure(page: Page, postIds: string[]): Promise<RawPost[]> {
  // The address a person would open: the post's own, as it was seen in the feed.
  const known = await pool.query<{ id: string; url: string }>('select id, url from x_posts where id = any ($1::text[])', [postIds]);
  const urls = new Map(known.rows.map((r) => [r.id, r.url]));
  const out: RawPost[] = [];
  for (const id of postIds) {
    if (stopping) break;
    const url = urls.get(id);
    await open(page, url && url.startsWith('https://x.com/') ? url : `https://x.com/i/status/${id}`);
    await page.locator(SELECTORS.post).first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined);
    const post = (await readPosts(page)).find((p) => p.id === id);
    // A deleted or hidden post simply yields nothing.
    if (post) out.push(post);
    await pause(POST_PAGE_PAUSE_MS);
  }
  return out;
}

async function runTask(page: Page, task: ClaimedTask): Promise<RawPost[]> {
  if (task.kind === 'read_source') {
    if (!task.source) throw new Error('Источник задания удалён.');
    return readSource(page, sourceUrl(task.source.kind, task.source.value));
  }
  if (task.kind === 'search') {
    if (!task.search) throw new Error('Герой задания удалён.');
    // The same search a person would type into X; the result page is read like any other.
    return readSource(page, xSearchUrl(task.search.query), config.agentSearchScreens);
  }
  return remeasure(page, task.postIds);
}

async function runAgent(account: Account): Promise<void> {
  const log = (msg: string) => console.log(`${new Date().toISOString()} [@${account.handle}] ${msg}`);
  const channel = parseChannel(config.agentBrowserChannel);
  const profileDir = profileDirFor(config.profilesDir, account.handle, channel);
  mkdirSync(profileDir, { recursive: true });

  const context = await chromium.launchPersistentContext(profileDir, {
    headless: config.agentHeadless,
    viewport: { width: 1280, height: 900 },
    // The installed browser when one is named in .env; the profile was signed in to in that same browser.
    ...(channel ? { channel } : {}),
  });
  const page = context.pages()[0] ?? (await context.newPage());

  try {
    await open(page, 'https://x.com/home');
    log('сессия в порядке, беру задания');

    while (!stopping) {
      // The operator may have pressed "Пауза" in the panel.
      if ((await currentStatus(account.id)) !== 'active') {
        log('аккаунт больше не активен, останавливаюсь');
        break;
      }

      const task = await claimTask(account.id, account.nicheId);
      if (!task) {
        await pause(IDLE_PAUSE_MS);
        continue;
      }

      try {
        const posts = await runTask(page, task);
        if (task.kind === 'search' && task.search) {
          // Search results are not the niche's feed: they are kept only as "who already posted this hero".
          const kept = await recordSearch(task.search.candidateId, posts);
          await completeTask(task.id, kept);
          log(`задание ${task.id}: поиск в X, постов на странице ${posts.length}, про героя ${kept}`);
        } else {
          const stored = await ingestPosts(account.nicheId, account.id, posts);
          await completeTask(task.id, posts.length);
          if (task.kind === 'remeasure') {
            // A page that gave nothing back (deleted or hidden post) counts as a miss; after three it is left alone.
            const found = posts.map((p) => p.id);
            const missed = task.postIds.filter((id) => !found.includes(id));
            if (found.length) await pool.query('update x_posts set views_misses = 0 where id = any ($1::text[])', [found]);
            // Stopped half-way: the pages not reached are not misses.
            if (missed.length && !stopping) {
              await pool.query('update x_posts set views_misses = views_misses + 1 where id = any ($1::text[])', [missed]);
            }
            log(`задание ${task.id}: открыто страниц постов ${task.postIds.length}, просмотры прочитаны у ${stored.measured}, страниц без поста ${missed.length}`);
          } else {
            log(`задание ${task.id}: постов ${posts.length}, новых ${stored.created}, замеров ${stored.measured}`);
          }
        }
        await pool.query('update accounts set last_seen_at = now() where id = $1', [account.id]);
      } catch (err) {
        if (err instanceof SessionStopped) {
          await releaseTask(task.id);
          throw err;
        }
        const message = err instanceof Error ? err.message : String(err);
        await failTask(task.id, message);
        log(`задание ${task.id} не выполнено: ${message}`);
      }
      await pause(config.agentTaskPauseSeconds * 1000);
    }
  } catch (err) {
    if (err instanceof SessionStopped) {
      await markStopped(account, err.state);
      log(`остановлен: ${STOP_NOTES[err.state].note}`);
    } else {
      log(`ошибка: ${err instanceof Error ? err.message : String(err)}`);
    }
  } finally {
    await context.close().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  await migrate();
  const only = process.argv.slice(2).map((h) => h.replace(/^@/, '').toLowerCase());

  const { rows } = await pool.query<{ id: number; niche_id: number | null; handle: string }>(
    `select id, niche_id, handle from accounts where status = 'active' order by handle`,
  );
  const accounts: Account[] = rows
    .filter((r) => r.niche_id !== null && (only.length === 0 || only.includes(r.handle.toLowerCase())))
    .map((r) => ({ id: r.id, nicheId: r.niche_id!, handle: r.handle }));

  if (accounts.length === 0) {
    console.log('Нет активных аккаунтов. Добавьте аккаунт в панели и войдите: npm run agent:login -- <имя>');
    return;
  }

  const stop = () => {
    stopping = true;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  console.log(`Запускаю агентов: ${accounts.map((a) => '@' + a.handle).join(', ')}`);
  await Promise.all(accounts.map(runAgent));
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());

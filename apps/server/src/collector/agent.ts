/**
 * Collector agents: one browser profile per account, each taking tasks from the queue.
 *   npm run agent                 - all accounts with status "active", also those put to work later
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
import { SearchClosed, trustedSearch } from './search';

logToFile(config.logsDir, 'agent');

const IDLE_PAUSE_MS = 30_000;
const SCROLL_PAUSE_MS = 1_500;
/** Pause between two post pages opened in a row to read their views. */
const POST_PAGE_PAUSE_MS = 5_000;
const NAV_TIMEOUT_MS = 30_000;
const HOME = 'https://x.com/home';
/** X tells about a suspension only on the home page, so a working agent looks there this often. */
const HOME_EVERY_MS = 30 * 60_000;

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

type StopReason = Exclude<SessionState, 'ok'> | 'search_closed';

/** Raised when the page shows that the account can no longer work. */
class SessionStopped extends Error {
  constructor(readonly state: StopReason) {
    super(`session ${state}`);
  }
}

const STOP_NOTES: Record<StopReason, { status: AccountStatus; note: string }> = {
  logged_out: { status: 'logged_out', note: 'X просит войти в аккаунт.' },
  limited: { status: 'limited', note: 'X показал проверку или ограничил аккаунт.' },
  suspended: { status: 'suspended', note: 'На главной странице X написано: «Your account is suspended».' },
  search_closed: { status: 'limited', note: 'X не показывает этому аккаунту результаты поиска, даже по самым частым словам. Похоже на ограничение: проверьте поиск в X вручную.' },
  unknown: { status: 'limited', note: 'Страница X не распознана: это не лента и не форма входа. Проверьте аккаунт вручную.' },
};

async function markStopped(account: Account, state: StopReason): Promise<void> {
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

/** Looks at the home page, the only place where X says that the account is suspended. */
async function checkHome(page: Page): Promise<void> {
  await open(page, HOME);
  // The notice comes together with the feed, a little after the page itself.
  await page.locator(SELECTORS.post).first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined);
  const state = await sessionState(page);
  if (state !== 'ok') throw new SessionStopped(state);
}

/** Opens a page of posts (a source or a search) and reads them while scrolling a fixed number of screens. */
async function readSource(page: Page, url: string, screens = config.agentScrollScreens): Promise<RawPost[]> {
  await open(page, url);
  // An empty source is normal: wait for the first post but do not fail without one.
  await page.locator(SELECTORS.post).first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined);

  const seen = new Map<string, RawPost>();
  // The latest reading wins, but a picture that has scrolled out of view is not forgotten.
  const remember = (post: RawPost) => seen.set(post.id, { ...post, media: post.media ?? seen.get(post.id)?.media ?? null });
  for (let screen = 0; screen < screens && !stopping; screen++) {
    for (const post of await readPosts(page)) remember(post);
    await page.mouse.wheel(0, 2400);
    await sleep(SCROLL_PAUSE_MS);
  }
  for (const post of await readPosts(page)) remember(post);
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
    let first = true;
    const search = async (query: string) => {
      if (!first) await pause(config.agentTaskPauseSeconds * 1000);
      first = false;
      return readSource(page, xSearchUrl(query), config.agentSearchScreens);
    };
    return trustedSearch(search, task.search.query).catch(async (err: unknown) => {
      if (!(err instanceof SearchClosed) || stopping) throw err;
      // A closed search is often the first sign of a suspension.
      await checkHome(page);
      throw new SessionStopped('search_closed');
    });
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
    await checkHome(page);
    let homeAt = Date.now();
    log('сессия в порядке, беру задания');

    while (!stopping) {
      // The operator may have pressed "Пауза" in the panel.
      if ((await currentStatus(account.id)) !== 'active') {
        log('аккаунт больше не активен, останавливаюсь');
        break;
      }
      if (Date.now() - homeAt > HOME_EVERY_MS) {
        await checkHome(page);
        homeAt = Date.now();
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

/** How often the program looks whether an account was put to work in the panel. */
const ACCOUNTS_PAUSE_MS = 15_000;
/** A browser that closed by itself is opened again after a minute, then after two, and so on up to half an hour. */
const REOPEN_MS = 60_000;
const REOPEN_LONGEST_MS = 30 * 60_000;
/** An agent that worked this long before its browser closed starts the count anew. */
const WORKED_MS = 10 * 60_000;

async function activeAccounts(only: string[]): Promise<Account[]> {
  const { rows } = await pool.query<{ id: number; niche_id: number | null; handle: string }>(
    `select id, niche_id, handle from accounts where status = 'active' order by handle`,
  );
  return rows
    .filter((r) => r.niche_id !== null && (only.length === 0 || only.includes(r.handle.toLowerCase())))
    .map((r) => ({ id: r.id, nicheId: r.niche_id!, handle: r.handle }));
}

/**
 * Runs an agent for every active account and waits for more. An account X has stopped is no longer
 * active, so nothing here opens it again: that is up to the operator and the button in the panel.
 */
async function main(): Promise<void> {
  await migrate();
  const only = process.argv.slice(2).map((h) => h.replace(/^@/, '').toLowerCase());

  const stop = () => {
    stopping = true;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  const say = (text: string) => console.log(`${new Date().toISOString()} ${text}`);
  const running = new Map<number, Promise<void>>();
  const falls = new Map<number, { times: number; notBefore: number }>();
  let idleSaid = false;
  while (!stopping) {
    try {
      for (const account of await activeAccounts(only)) {
        if (running.has(account.id) || Date.now() < (falls.get(account.id)?.notBefore ?? 0)) continue;
        idleSaid = false;
        say(`запускаю агента @${account.handle}`);
        const started = Date.now();
        const work = runAgent(account)
          .catch((err: unknown) => say(`[@${account.handle}] ${err instanceof Error ? err.message : String(err)}`))
          .then(async () => {
            // Stopped by X or by the operator: not a fall, and "Возобновить" works at once.
            if ((await currentStatus(account.id).catch(() => 'active')) !== 'active') return void falls.delete(account.id);
            const times = Date.now() - started > WORKED_MS ? 1 : (falls.get(account.id)?.times ?? 0) + 1;
            falls.set(account.id, { times, notBefore: Date.now() + Math.min(REOPEN_LONGEST_MS, REOPEN_MS * 2 ** (times - 1)) });
          })
          .finally(() => running.delete(account.id));
        running.set(account.id, work);
      }
      if (running.size === 0 && falls.size === 0 && !idleSaid) {
        say('активных аккаунтов нет, жду: войти — npm run agent:login -- <имя>, вернуть остановленный — «Возобновить» в панели');
        idleSaid = true;
      }
    } catch (err) {
      say(`не прочитал список аккаунтов: ${err instanceof Error ? err.message : String(err)}`);
    }
    await pause(ACCOUNTS_PAUSE_MS);
  }
  await Promise.all(running.values());
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());

/**
 * Shows what the agent sees on a page of X, for fixing selectors after X changes its markup.
 *   npm run agent:probe -- <handle> [address]
 *
 * Opens the account profile the way an agent does, waits a few seconds and prints
 * which of the expected elements are on the page. Reads only; presses nothing.
 */
import { chromium } from 'playwright';
import { config } from '../config';
import { parseChannel, profileDirFor } from './browser';
import { readPosts, SELECTORS, sessionState } from './extract';

/** Runs in the page; a string for the same reason as READ_POSTS_IN_PAGE. */
const PROBE_IN_PAGE = `(sel) => {
  const count = (q) => { try { return document.querySelectorAll(q).length; } catch { return -1; } };
  const ids = {};
  for (const el of document.querySelectorAll('[data-testid]')) {
    const id = el.getAttribute('data-testid');
    ids[id] = (ids[id] || 0) + 1;
  }
  const main = document.querySelector(sel.mainColumn);
  const firstPost = document.querySelector('article');
  return {
    selectors: Object.fromEntries(Object.entries(sel).map(([k, q]) => [k, count(q)])),
    mainVisible: main ? main.getBoundingClientRect().width > 0 : false,
    generic: {
      article: count('article'),
      roleArticle: count('[role="article"]'),
      main: count('main'),
      roleMain: count('[role="main"]'),
      time: count('time[datetime]'),
      statusLinks: count('a[href*="/status/"]'),
    },
    testIds: Object.entries(ids).sort((a, b) => b[1] - a[1]).slice(0, 45).map(([k, n]) => k + '×' + n).join(', '),
    firstPostIds: firstPost
      ? Array.from(new Set(Array.from(firstPost.querySelectorAll('[data-testid]')).map((e) => e.getAttribute('data-testid')))).join(', ')
      : '',
    firstPostAttrs: firstPost ? Array.from(firstPost.attributes).map((a) => a.name + '=' + a.value.slice(0, 30)).join(' ') : '',
  };
}`;

async function main(): Promise<void> {
  const handle = (process.argv[2] ?? '').replace(/^@/, '');
  const url = process.argv[3] ?? 'https://x.com/home';
  if (!handle) {
    console.log('Укажите аккаунт: npm run agent:probe -- <имя> [адрес]');
    process.exitCode = 1;
    return;
  }
  const channel = parseChannel(config.agentBrowserChannel);
  const context = await chromium.launchPersistentContext(profileDirFor(config.profilesDir, handle, channel), {
    headless: false,
    viewport: { width: 1280, height: 900 },
    ...(channel ? { channel } : {}),
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    console.log(`вкладок при запуске: ${context.pages().length}`);
    const gone = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 }).then(
      () => 'ok',
      (e: unknown) => `ошибка: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`,
    );
    console.log(`переход: ${gone}`);
    await new Promise((r) => setTimeout(r, 8000));
    console.log(`адрес: ${page.url()}`);
    console.log(`заголовок: ${await page.title().catch(() => '?')}`);
    const facts = await page.evaluate<Record<string, unknown>>(`(${PROBE_IN_PAGE})(${JSON.stringify(SELECTORS)})`);
    console.log(`мои селекторы (сколько найдено): ${JSON.stringify(facts.selectors)}`);
    console.log(`главная колонка видна: ${String(facts.mainVisible)}`);
    console.log(`общие элементы: ${JSON.stringify(facts.generic)}`);
    console.log(`data-testid на странице: ${String(facts.testIds)}`);
    console.log(`внутри первого поста: ${String(facts.firstPostIds)}`);
    console.log(`атрибуты первого поста: ${String(facts.firstPostAttrs)}`);
    console.log(`состояние сессии: ${await sessionState(page, 3000)}`);
    const posts = await readPosts(page).catch((e: unknown) => `ошибка: ${e instanceof Error ? e.message : String(e)}`);
    if (typeof posts === 'string') console.log(`чтение постов: ${posts}`);
    else console.log(`прочитано постов: ${posts.length}; первый: ${JSON.stringify(posts[0] ?? null).slice(0, 400)}`);
  } finally {
    await context.close().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

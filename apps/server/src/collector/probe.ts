/**
 * Shows what the agent sees on a page of X, for fixing selectors after X changes its markup.
 *   npm run agent:probe -- <handle> [address]
 *
 * Opens the account profile the way an agent does, waits a few seconds and prints
 * which of the expected elements are on the page. Reads only; presses nothing.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { config, repoRoot } from '../config';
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

/**
 * Runs in the page. Draws the structure of one element as an indented outline:
 * tag, the attributes that can serve as anchors, and the first words of each text.
 * Wrappers that carry nothing are skipped, pictures and icons are not descended into.
 */
const OUTLINE_IN_PAGE = `(postLimit) => {
  const cut = (v, n) => { v = String(v).replace(/\\s+/g, ' ').trim(); return v.length > n ? v.slice(0, n) + '…' : v; };
  const KEEP = ['role', 'aria-label', 'aria-labelledby', 'href', 'title', 'datetime', 'lang', 'dir', 'type', 'alt', 'name', 'tabindex'];
  const describe = (el) => {
    const parts = [el.tagName.toLowerCase()];
    for (const a of Array.from(el.attributes)) {
      if (KEEP.includes(a.name) || a.name.startsWith('data-')) parts.push(a.name + '=' + JSON.stringify(cut(a.value, a.name === 'aria-label' ? 140 : 70)));
    }
    const cls = el.getAttribute('class');
    if (cls) parts.push('class=' + JSON.stringify(cut(cls, 34)));
    return parts.join(' ');
  };
  const anchors = (el) => Array.from(el.attributes).some((a) => KEEP.includes(a.name) || a.name.startsWith('data-'));
  const outline = (root, max) => {
    const limit = max;
    const lines = [];
    let size = 0;
    const walk = (el, depth) => {
      if (size > limit) return;
      const tag = el.tagName.toLowerCase();
      const kids = Array.from(el.childNodes);
      const ownText = kids.filter((k) => k.nodeType === 3 && k.textContent.trim()).map((k) => k.textContent).join(' ');
      const elKids = kids.filter((k) => k.nodeType === 1);
      const plainWrapper = !anchors(el) && !ownText && elKids.length === 1 && depth > 0;
      let next = depth;
      if (!plainWrapper) {
        const line = '  '.repeat(Math.min(depth, 14)) + describe(el) + (ownText ? ' ' + JSON.stringify(cut(ownText, 60)) : '');
        lines.push(line);
        size += line.length + 1;
        next = depth + 1;
      }
      if (tag === 'svg' || tag === 'img' || tag === 'video' || tag === 'picture') return;
      for (const k of elKids) walk(k, next);
    };
    walk(root, 0);
    if (size > limit) lines.push('… (обрезано)');
    return lines.join('\\n');
  };
  const chain = (el) => {
    const up = [];
    for (let p = el.parentElement; p && p !== document.body && up.length < 9; p = p.parentElement) up.push(describe(p));
    return up;
  };
  const posts = Array.from(document.querySelectorAll('article'));
  const roleArticles = Array.from(document.querySelectorAll('[role="article"]'));
  const withVideo = posts.find((p) => p.querySelector('video'));
  const picked = [posts[0], withVideo && withVideo !== posts[0] ? withVideo : posts[1]].filter(Boolean);
  const nav = Array.from(document.querySelectorAll('nav a[href], header a[href], aside a[href]')).slice(0, 24)
    .map((a) => a.getAttribute('href') + (a.getAttribute('aria-label') ? '(' + cut(a.getAttribute('aria-label'), 20) + ')' : ''));
  const main = document.querySelector('main');
  return {
    nav: nav.join('  '),
    main: main ? describe(main) : 'нет',
    mainChildren: main ? Array.from(main.children).slice(0, 6).map(describe) : [],
    labelled: Array.from(document.querySelectorAll('main [aria-label]')).slice(0, 14).map((e) => e.tagName.toLowerCase() + ':' + cut(e.getAttribute('aria-label'), 60)),
    articleInsideRole: posts[0] ? Boolean(posts[0].closest('[role="article"]')) : false,
    roleInsideArticle: posts[0] ? Boolean(posts[0].querySelector('[role="article"]')) : false,
    firstRoleArticle: roleArticles[0] ? describe(roleArticles[0]) : 'нет',
    chain: posts[0] ? chain(posts[0]) : [],
    outlines: picked.map((p) => outline(p, postLimit)),
    html: posts.slice(0, 3).map((p) => p.outerHTML),
    firstHref: roleArticles[0] ? roleArticles[0].getAttribute('data-href') : null,
    counters: (() => {
      const g = Array.from(document.querySelectorAll('[role="group"][aria-label]')).find((x) => x.querySelector('[data-engagement-action]'));
      return g ? outline(g, 3200) : 'нет';
    })(),
    actions: Array.from(new Set(Array.from(document.querySelectorAll('[data-engagement-action]')).map((e) => e.getAttribute('data-engagement-action')))).join(', '),
    times: Array.from(document.querySelectorAll('time')).slice(0, 3).map((t) => (t.getAttribute('datetime') || '-') + ' ' + cut(t.textContent || '', 30)),
    analyticsLinks: document.querySelectorAll('a[href$="/analytics"]').length,
    digitLabels: Array.from((main || document.body).querySelectorAll('[aria-label]')).map((e) => e.getAttribute('aria-label') || '').filter((l) => /\\d/.test(l)).slice(0, 30).map((l) => cut(l, 90)),
    viewTexts: (() => {
      const found = [];
      const walker = document.createTreeWalker(main || document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n && found.length < 12; n = walker.nextNode()) {
        if (!/view|просмотр/i.test(n.textContent || '')) continue;
        const parent = n.parentElement;
        if (!parent) continue;
        found.push(parent.tagName.toLowerCase() + ' ' + JSON.stringify(cut(n.textContent, 50)) + ' внутри ' + JSON.stringify(cut((parent.parentElement || parent).textContent || '', 90)));
      }
      return found;
    })(),
  };
}`;

interface Shape {
  nav: string;
  main: string;
  mainChildren: string[];
  labelled: string[];
  articleInsideRole: boolean;
  roleInsideArticle: boolean;
  firstRoleArticle: string;
  chain: string[];
  outlines: string[];
  html: string[];
  firstHref: string | null;
  counters: string;
  actions: string;
  times: string[];
  analyticsLinks: number;
  digitLabels: string[];
  viewTexts: string[];
}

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
    const state = await sessionState(page, 3000);
    console.log(`состояние сессии: ${state}`);
    const posts = await readPosts(page).catch((e: unknown) => `ошибка: ${e instanceof Error ? e.message : String(e)}`);
    if (typeof posts === 'string') console.log(`чтение постов: ${posts}`);
    else console.log(`прочитано постов: ${posts.length}; первый: ${JSON.stringify(posts[0] ?? null).slice(0, 400)}`);

    // Structure of the page, for rewriting the selectors after X changes its markup.
    const shapeOf = (limit: number) => page.evaluate<Shape>(`(${OUTLINE_IN_PAGE})(${limit})`);
    const home = await shapeOf(1800);
    const lines = [
      `XDAO probe ${new Date().toISOString()} ${page.url()}`,
      `selectors: ${JSON.stringify(facts.selectors)}`,
      `generic: ${JSON.stringify(facts.generic)}`,
      `testids: ${String(facts.testIds)}`,
      `session: ${state}`,
      `parsed posts: ${typeof posts === 'string' ? posts : posts.length}`,
      ...(typeof posts === 'string' ? [] : posts.slice(0, 3).map((p) => `  ${JSON.stringify(p).slice(0, 330)}`)),
      `links: ${home.nav}`,
      `labelled in main: ${home.labelled.join(' | ')}`,
      `engagement actions on page: ${home.actions}`,
      `time elements: ${home.times.join(' | ') || 'нет'}; analytics links: ${home.analyticsLinks}`,
      `labels with numbers: ${home.digitLabels.join(' | ')}`,
      `texts about views: ${home.viewTexts.join(' | ') || 'нет'}`,
      ``,
      `--- counters of the first post ---`,
      home.counters,
      ...home.outlines.flatMap((o, i) => [``, `--- post ${i + 1} ---`, o]),
    ];
    const html = [...home.html];

    // The page of one post: its counters may differ from the feed (views used to be shown only there).
    if (home.firstHref && process.env.PROBE_SKIP_POST_PAGE !== '1') try {
      const postUrl = new URL(home.firstHref, 'https://x.com').toString();
      await page.goto(postUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 7000));
      const one = await shapeOf(4500);
      const onePosts = await readPosts(page).catch(() => []);
      lines.push(
        ``,
        `=== PAGE OF ONE POST ${page.url()} ===`,
        `session: ${await sessionState(page, 3000)}`,
        `parsed posts: ${onePosts.length}`,
        ...onePosts.slice(0, 2).map((p) => `  ${JSON.stringify(p).slice(0, 330)}`),
        `engagement actions on page: ${one.actions}`,
        `time elements: ${one.times.join(' | ') || 'нет'}; analytics links: ${one.analyticsLinks}`,
        `labels with numbers: ${one.digitLabels.join(' | ')}`,
        `texts about views: ${one.viewTexts.join(' | ') || 'нет'}`,
        ``,
        `--- counters of the first post ---`,
        one.counters,
        ``,
        `--- post 1 ---`,
        one.outlines[0] ?? 'нет',
      );
      html.push('<!-- ===== page of one post ===== -->', ...one.html.slice(0, 1));
    } catch (err) {
      lines.push(``, `=== PAGE OF ONE POST: error ${err instanceof Error ? err.message.split('\n')[0] : String(err)} ===`);
    }

    const report = lines.join('\n');
    const reportFile = join(repoRoot, 'probe.txt');
    writeFileSync(reportFile, report, 'utf8');
    writeFileSync(join(repoRoot, 'probe-posts.html'), html.join('\n\n<!-- next post -->\n\n'), 'utf8');
    console.log(`устройство страницы записано: ${reportFile} (${report.length} знаков)`);
  } finally {
    await context.close().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

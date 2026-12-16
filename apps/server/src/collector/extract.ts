import { parseCount, parseMedia, postTimeFromId, type RawPost } from '@xdao/shared';
import type { Page } from 'playwright';

/**
 * Everything that depends on X's page markup is in this file.
 *
 * STATUS: X replaced its page markup in 2026. The "new markup" part below was written
 * from dumps of the live site taken on 15.12.2026 (npm run agent:probe). In a feed a post
 * shows its text, replies, reposts and likes but no view count; the view count is only on
 * the post's own page, in the label of its counters ("…, 87953 views").
 * The "old markup" part is kept because X may still serve the old page to some accounts;
 * it was only ever checked against a local test page.
 * When X changes the page again: run agent:probe, read probe.txt, fix this file.
 */
export const SELECTORS = {
  /** A post in either markup, in a feed or on its own page; used to wait until the page has filled. */
  post: 'article',
  /** Present on every signed-in page: the main column of the old markup, the navigation link of the new one. */
  mainColumn: '[data-testid="primaryColumn"], a[href="/notifications"]',

  // New markup: a wrapper with the post address, the text marked with its language, a group of counters.
  newPost: '[role="article"][data-href*="/status/"]',
  newText: 'div[lang]',
  newCounters: '[role="group"][aria-label]',

  // Old markup.
  oldPost: 'article[data-testid="tweet"]',
  text: '[data-testid="tweetText"]',
  time: 'time[datetime]',
  viewsLink: 'a[href$="/analytics"]',
  reply: '[data-testid="reply"]',
  repost: '[data-testid="retweet"], [data-testid="unretweet"]',
  like: '[data-testid="like"], [data-testid="unlike"]',
} as const;

/** What the in-page function returns: raw strings, parsed later in Node. */
interface DomPost {
  href: string;
  text: string;
  /** The page showed only the beginning, with a "Show more" button after it. */
  textCut: boolean;
  /** Null in the new markup, where the page shows only "13h"; the time is then taken from the post id. */
  datetime: string | null;
  views: string | null;
  replies: string | null;
  reposts: string | null;
  likes: string | null;
  /** Address of the post's picture or of its video's still. */
  media: string | null;
  hasVideo: boolean;
}

/**
 * Runs inside the page. Kept as a string of plain JavaScript on purpose: when a
 * function object is passed to page.evaluate, the TypeScript runner (tsx) adds
 * helper calls to it that do not exist in the page, and the call fails.
 * Receives the selectors as its only argument.
 */
const READ_POSTS_IN_PAGE = `(sel) => {
  const label = (root, selector) => {
    const el = root.querySelector(selector);
    if (!el) return null;
    return el.getAttribute('aria-label') || el.textContent || null;
  };
  const viewsText = /^\\s*[\\d.,\\s]+[KMBкмтысмлнрд.]*\\s+(views|просмотр)/i;
  const posts = [];
  // A long post in a feed ends with a "Show more" button inside its text. The button is told by
  // its place, not by its words: they depend on the language of the account.
  const textOf = (el) => {
    if (!el) return { text: '', textCut: false };
    const all = (el.textContent || '').trim();
    const button = Array.from(el.querySelectorAll('button')).pop();
    const words = button ? (button.textContent || '').trim() : '';
    if (!words || /^[$#@]/.test(words) || !all.endsWith(words)) return { text: all, textCut: false };
    return { text: all.slice(0, all.length - words.length).trim(), textCut: true };
  };
  // The first picture of the post itself. Avatars, emoji and link icons live under other addresses.
  const mediaOf = (root, own) => {
    const video = Array.from(root.querySelectorAll('video')).find(own) || null;
    const picture = /pbs\\.twimg\\.com\\/(media|card_img|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\\//;
    const found = [];
    if (video) found.push(video.poster);
    for (const el of Array.from(root.querySelectorAll('img, [style*="pbs.twimg.com"]'))) {
      if (!own(el)) continue;
      if (el.tagName === 'IMG') found.push(el.currentSrc || el.src);
      else found.push((/url\\(["']?([^"')]+)/.exec(el.getAttribute('style') || '') || [])[1]);
    }
    return { media: found.find((u) => u && picture.test(u)) || null, hasVideo: video !== null };
  };

  // ---- New markup ----
  // A post in a feed, on a profile, in search or among replies sits in a wrapper that carries its address.
  const roots = [];
  for (const wrap of Array.from(document.querySelectorAll(sel.newPost))) {
    // A post quoted inside another one is not a post of this page.
    if (wrap.parentElement && wrap.parentElement.closest(sel.newPost)) continue;
    roots.push({ root: wrap, art: wrap.querySelector('article'), href: wrap.getAttribute('data-href'), wrapped: true });
  }
  // The post a page is about (its own page) has no such wrapper; its address is in its links.
  // Only there does X show the view count.
  const statusPath = /^\\/[A-Za-z0-9_]{1,15}\\/status\\/\\d+$/;
  for (const art of Array.from(document.querySelectorAll('article'))) {
    if (art.matches(sel.oldPost) || art.closest(sel.newPost)) continue;
    if (art.parentElement && art.parentElement.closest('article')) continue;
    const inside = (el) => el.closest('article') === art;
    if (!Array.from(art.querySelectorAll('[data-engagement-action]')).some(inside)) continue;
    const links = Array.from(art.querySelectorAll('a[href]')).filter(inside).map((a) => a.getAttribute('href') || '');
    const analytics = links.find((h) => /\\/status\\/\\d+\\/analytics$/.test(h));
    const href = analytics ? analytics.replace(/\\/analytics$/, '') : links.find((h) => statusPath.test(h));
    if (href) roots.push({ root: art, art, href, wrapped: false });
  }

  for (const { root, art, href, wrapped } of roots) {
    // Belongs to this post: not to a post quoted inside it, not to another wrapper.
    const own = (el) => {
      if (!el || !root.contains(el)) return false;
      const a = el.closest('article');
      if (a && art && a !== art) return false;
      return (el.closest(sel.newPost) || null) === (wrapped ? root : null);
    };

    // Ads carry a filled "promoted" mark.
    const promoted = Array.from(root.querySelectorAll('[id$="-promoted"]')).find(own);
    if (promoted && (promoted.textContent || '').trim()) continue;

    const textEl = Array.from(root.querySelectorAll(sel.newText)).find(own);
    const group = Array.from(root.querySelectorAll(sel.newCounters)).find(
      (g) => own(g) && g.querySelector('[data-engagement-action]'),
    );
    // Label of one counter, e.g. "654 Likes. Like"; null when the counter is not on the page.
    const counter = (name) => {
      const box = group ? group.querySelector('[data-engagement-action="' + name + '"]') : null;
      if (!box) return null;
      const el = box.matches('[aria-label]') ? box : box.querySelector('[aria-label]');
      return (el && el.getAttribute('aria-label')) || box.textContent || '';
    };
    // A counter that is there but shows no number means zero.
    const count = (name) => {
      const text = counter(name);
      if (text === null) return null;
      return /\\d/.test(text) ? text : '0';
    };

    // Views: a part of the group label ("…, 87953 views"), a counter of their own,
    // any label that says "N views", or plain text such as "87.9K Views".
    let views = null;
    if (group) {
      const part = (group.getAttribute('aria-label') || '').split(',').find((p) => viewsText.test(p));
      if (part) views = part;
    }
    if (!views) {
      for (const name of ['views', 'view', 'analytics', 'impressions']) {
        const text = counter(name);
        if (text && /\\d/.test(text)) { views = text; break; }
      }
    }
    if (!views) {
      const hit = Array.from(root.querySelectorAll('[aria-label]')).find((e) => own(e) && viewsText.test(e.getAttribute('aria-label') || ''));
      if (hit) views = hit.getAttribute('aria-label');
    }
    if (!views) {
      const hit = Array.from(root.querySelectorAll('span, a, div')).find(
        (e) => own(e) && e.children.length <= 2 && viewsText.test(e.textContent || ''),
      );
      if (hit) views = hit.textContent;
    }

    posts.push({
      href,
      ...textOf(textEl),
      datetime: null,
      views,
      replies: count('reply'),
      reposts: count('retweet'),
      likes: count('like'),
      ...mediaOf(root, own),
    });
  }

  // ---- Old markup ----
  for (const article of Array.from(document.querySelectorAll(sel.oldPost))) {
    // Ads and "who to follow" blocks have no timestamp link: skip them.
    const time = article.querySelector(sel.time);
    const link = time ? time.closest('a') : null;
    const href = link ? link.getAttribute('href') : null;
    const datetime = time ? time.getAttribute('datetime') : null;
    if (!href || !datetime) continue;

    // On a single post's own page the view count is plain text next to the time
    // ("1.2M Views") rather than an analytics link.
    let views = label(article, sel.viewsLink);
    if (!views) {
      const hit = Array.from(article.querySelectorAll('span')).find((s) => viewsText.test(s.textContent || ''));
      views = hit ? hit.textContent : null;
    }

    const textEl = article.querySelector(sel.text);
    posts.push({
      href,
      text: textEl ? textEl.textContent || '' : '',
      textCut: article.querySelector('[data-testid="tweet-text-show-more-link"]') !== null,
      datetime,
      views,
      replies: label(article, sel.reply),
      reposts: label(article, sel.repost),
      likes: label(article, sel.like),
      ...mediaOf(article, (el) => el.closest(sel.oldPost) === article),
    });
  }
  return posts;
}`;

const STATUS_PATH = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d{5,25})/;

/** Posts currently rendered on the page, normalised. Posts without a readable link or date are dropped. */
export async function readPosts(page: Page): Promise<RawPost[]> {
  const raw = await page.evaluate<DomPost[]>(`(${READ_POSTS_IN_PAGE})(${JSON.stringify(SELECTORS)})`);
  const posts: RawPost[] = [];
  for (const r of raw) {
    const match = STATUS_PATH.exec(r.href ?? '');
    if (!match) continue;
    const handle = match[1]!;
    const id = match[2]!;
    const shown = r.datetime ? Date.parse(r.datetime) : NaN;
    const postedAt = Number.isFinite(shown) ? shown : postTimeFromId(id);
    if (postedAt === null) continue;
    posts.push({
      id,
      authorHandle: handle,
      url: `https://x.com/${handle}/status/${id}`,
      text: r.text.trim(),
      textCut: r.textCut,
      postedAt: new Date(postedAt).toISOString(),
      views: parseCount(r.views),
      likes: parseCount(r.likes),
      reposts: parseCount(r.reposts),
      replies: parseCount(r.replies),
      media: parseMedia(r.media, r.hasVideo),
    });
  }
  return posts;
}

export type SessionState = 'ok' | 'logged_out' | 'limited' | 'suspended' | 'unknown';

/**
 * Runs in the page (kept as a string, see READ_POSTS_IN_PAGE). X puts the suspension notice
 * at the top of the home page, outside any post; posts are removed first so that somebody
 * writing these words in a post does not count.
 */
const SUSPENDED_IN_PAGE = `(sel) => {
  const main = document.querySelector('main') || document.querySelector('[data-testid="primaryColumn"]');
  if (!main) return false;
  const copy = main.cloneNode(true);
  copy.querySelectorAll('article, [role="article"]').forEach((a) => a.remove());
  return /your account is suspended|account has been suspended/i.test(copy.textContent || '');
}`;

function stateFromUrl(url: string): SessionState | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  if (/^\/(i\/flow\/login|login|logout)(\/|$)/.test(path)) return 'logged_out';
  if (/^\/account\/access(\/|$)/.test(path) || /^\/i\/flow\/(consent|challenge)/.test(path)) return 'limited';
  return null;
}

/**
 * Tells whether the session can keep working.
 * Anything that is not clearly a signed-in page counts as a reason to stop:
 * the agent never tries to get past a login form or a check.
 */
export async function sessionState(page: Page, timeoutMs = 15_000): Promise<SessionState> {
  const early = stateFromUrl(page.url());
  if (early) return early;

  const visible = await page
    .locator(SELECTORS.mainColumn)
    .first()
    .waitFor({ state: 'visible', timeout: timeoutMs })
    .then(
      () => true,
      () => false,
    );
  // The page may have redirected while we waited.
  const late = stateFromUrl(page.url());
  if (late) return late;
  if (!visible) return 'unknown';
  // An account X has suspended still shows a feed, read-only. It is not used for collection.
  const suspended = await page
    .evaluate<boolean>(`(${SUSPENDED_IN_PAGE})(${JSON.stringify(SELECTORS)})`)
    .catch(() => false);
  return suspended ? 'suspended' : 'ok';
}

import { parseCount, type RawPost } from '@xdao/shared';
import type { Page } from 'playwright';

/**
 * Everything that depends on X's page markup is in this file.
 *
 * STATUS: the selectors below were written from knowledge of the X web page and
 * checked only against a local test page with the same structure. They have not
 * yet been run against the live site. On the first live run compare a few posts
 * by eye; if X changed its markup, this is the only file to fix.
 */
export const SELECTORS = {
  post: 'article[data-testid="tweet"]',
  text: '[data-testid="tweetText"]',
  time: 'time[datetime]',
  viewsLink: 'a[href$="/analytics"]',
  reply: '[data-testid="reply"]',
  repost: '[data-testid="retweet"], [data-testid="unretweet"]',
  like: '[data-testid="like"], [data-testid="unlike"]',
  /** Present on every signed-in page. */
  mainColumn: '[data-testid="primaryColumn"]',
} as const;

/** What the in-page function returns: raw strings, parsed later in Node. */
interface DomPost {
  href: string;
  text: string;
  datetime: string;
  views: string | null;
  replies: string | null;
  reposts: string | null;
  likes: string | null;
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
  for (const article of Array.from(document.querySelectorAll(sel.post))) {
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
      datetime,
      views,
      replies: label(article, sel.reply),
      reposts: label(article, sel.repost),
      likes: label(article, sel.like),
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
    const match = STATUS_PATH.exec(r.href);
    const postedAt = Date.parse(r.datetime);
    if (!match || !Number.isFinite(postedAt)) continue;
    const handle = match[1]!;
    const id = match[2]!;
    posts.push({
      id,
      authorHandle: handle,
      url: `https://x.com/${handle}/status/${id}`,
      text: r.text.trim(),
      postedAt: new Date(postedAt).toISOString(),
      views: parseCount(r.views),
      likes: parseCount(r.likes),
      reposts: parseCount(r.reposts),
      replies: parseCount(r.replies),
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
  const main = document.querySelector(sel.mainColumn);
  if (!main) return false;
  const copy = main.cloneNode(true);
  copy.querySelectorAll('article').forEach((a) => a.remove());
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

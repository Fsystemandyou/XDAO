/**
 * The two ways an operator signs in to X on an account profile, and the check that follows.
 * Kept apart from login.ts so that it needs neither the database nor the settings file.
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { chromium, type BrowserContext } from 'playwright';
import { plainWindowArgs, type BrowserChannel } from './browser';
import { SELECTORS, sessionState, type SessionState } from './extract';

const HOME = 'https://x.com/home';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Window of Playwright's own Chromium: watch for the feed until the operator closes it. */
export async function signInDriven(handle: string, profileDir: string): Promise<SessionState> {
  const context = await chromium.launchPersistentContext(profileDir, { headless: false, viewport: null });
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(HOME, { waitUntil: 'domcontentloaded' }).catch(() => undefined);

  console.log(`Войдите в X как @${handle} в открывшемся окне. Когда увидите ленту, закройте окно.`);

  let signedIn = false;
  const closed = new Promise<void>((resolve) => context.on('close', () => resolve()));
  const watch = (async () => {
    for (;;) {
      await sleep(2000);
      const pages = context.pages();
      if (pages.length === 0) return;
      for (const p of pages) {
        const onMain = await p
          .locator(SELECTORS.mainColumn)
          .first()
          .isVisible()
          .catch(() => false);
        if (onMain && new URL(p.url()).pathname === '/home') signedIn = true;
      }
    }
  })().catch(() => undefined);
  await Promise.race([closed, watch]);
  await context.close().catch(() => undefined);
  return signedIn ? 'ok' : 'unknown';
}

/** Ordinary window of the installed browser. Resolves when the operator has closed it. */
export async function openPlainWindow(executable: string, profileDir: string, url = HOME): Promise<void> {
  const started = Date.now();
  const child = spawn(executable, plainWindowArgs(profileDir, url), { stdio: 'ignore' });
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', () => resolve());
  });
  // A browser that returns at once has handed the window to a copy that was already running,
  // so its exit says nothing about the window. Ask the operator instead.
  if (Date.now() - started < 8000) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    await rl.question('Когда войдёте в X и закроете это окно браузера, нажмите здесь Enter. ');
    rl.close();
  }
}

/** Opens the profile the way an agent does and reports what X shows on the home page. */
export async function checkSession(profileDir: string, channel: BrowserChannel, url = HOME): Promise<SessionState> {
  let context: BrowserContext | null = null;
  let lastError: unknown;
  // The browser may need a few seconds to let go of the profile after its window is closed.
  for (let attempt = 0; attempt < 4 && !context; attempt += 1) {
    await sleep(3000);
    try {
      context = await chromium.launchPersistentContext(profileDir, {
        headless: false,
        viewport: { width: 1280, height: 900 },
        ...(channel ? { channel } : {}),
      });
    } catch (err) {
      lastError = err;
    }
  }
  if (!context) throw lastError instanceof Error ? lastError : new Error(String(lastError));
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => undefined);
    return await sessionState(page, 20_000);
  } finally {
    await context.close().catch(() => undefined);
  }
}

/**
 * Opens a browser window on the account's profile so the operator can sign in by hand.
 *   npm run agent:login -- <handle>
 *
 * The program never sees or stores the password: the operator types it into X's
 * own page. Close the window when done; the session stays in the profile folder.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { config } from '../config';
import { pool } from '../db';
import { migrate } from '../migrate';
import { SELECTORS } from './extract';

async function main(): Promise<void> {
  const handle = (process.argv[2] ?? '').replace(/^@/, '');
  if (!handle) {
    console.log('Укажите аккаунт: npm run agent:login -- <имя>');
    process.exitCode = 1;
    return;
  }

  await migrate();
  const found = await pool.query<{ id: number }>('select id from accounts where lower(handle) = lower($1)', [handle]);
  const accountId = found.rows[0]?.id;
  if (!accountId) {
    console.log(`Аккаунт @${handle} не найден. Сначала добавьте его во вкладке «Мои аккаунты».`);
    process.exitCode = 1;
    return;
  }

  const profileDir = join(config.profilesDir, handle);
  mkdirSync(profileDir, { recursive: true });
  const context = await chromium.launchPersistentContext(profileDir, { headless: false, viewport: null });
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded' }).catch(() => undefined);

  console.log(`Войдите в X как @${handle} в открывшемся окне. Когда увидите ленту, закройте окно.`);

  // Watch for the signed-in page until the operator closes the window.
  let signedIn = false;
  const closed = new Promise<void>((resolve) => context.on('close', () => resolve()));
  const watch = (async () => {
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000));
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

  if (signedIn) {
    await pool.query(
      `update accounts set status = 'active', note = null, status_changed_at = now() where id = $1`,
      [accountId],
    );
    console.log(`Готово: @${handle} вошёл, аккаунт активен. Запустите агентов: npm run agent`);
  } else {
    console.log('Ленту X я не увидел, статус аккаунта не менял. Повторите вход, если нужно.');
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());

/**
 * Lets the operator sign in to X on the account's browser profile.
 *   npm run agent:login -- <handle>
 *
 * The program never sees or stores the password: the operator types it into X's own page.
 *
 * Two ways, chosen by AGENT_BROWSER_CHANNEL in .env:
 *  - empty: a window of Playwright's Chromium, opened by this program;
 *  - "msedge" / "chrome": an ordinary window of the installed browser, opened with no
 *    program attached. After the operator closes it, the profile is opened once the way
 *    an agent opens it, to see whether X shows the feed there.
 */
import { mkdirSync } from 'node:fs';
import { config } from '../config';
import { pool } from '../db';
import { migrate } from '../migrate';
import { findBrowser, parseChannel, profileDirFor } from './browser';
import type { SessionState } from './extract';
import { checkSession, openPlainWindow, signInDriven } from './signin';

const RESULT_NOTES: Record<Exclude<SessionState, 'ok'>, string> = {
  logged_out: 'X просит войти: вход не сохранился. Статус аккаунта не менял. Повторите вход.',
  limited: 'X показал проверку или ограничение. Статус аккаунта не менял. Пройдите проверку в обычном браузере и повторите вход позже.',
  suspended: 'X заблокировал этот аккаунт (на главной странице написано, что он suspended). Для сбора он не используется. Подключите другой аккаунт.',
  unknown: 'Ленту X я не увидел, статус аккаунта не менял. Повторите вход, если нужно.',
};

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

  const channel = parseChannel(config.agentBrowserChannel);
  const profileDir = profileDirFor(config.profilesDir, handle, channel);
  mkdirSync(profileDir, { recursive: true });

  let state: SessionState;
  if (channel) {
    const executable = findBrowser(channel, config.agentBrowserPath);
    if (!executable) {
      console.log(
        `Не нашёл установленный браузер (${channel}). Укажите полный путь к его программе в .env: AGENT_BROWSER_PATH=...`,
      );
      process.exitCode = 1;
      return;
    }
    console.log(`Открываю обычное окно браузера. Войдите в X как @${handle}. Когда увидите ленту, закройте окно.`);
    await openPlainWindow(executable, profileDir);
    console.log('Окно закрыто. Открываю профиль так, как его откроет агент, и смотрю на ленту. Это окно закроется само.');
    state = await checkSession(profileDir, channel);
  } else {
    state = await signInDriven(handle, profileDir);
  }

  if (state === 'ok') {
    await pool.query(
      `update accounts set status = 'active', note = null, status_changed_at = now() where id = $1`,
      [accountId],
    );
    console.log(`Готово: @${handle} вошёл, аккаунт активен. Запустите агентов: npm run agent`);
  } else {
    if (state === 'suspended') {
      await pool.query(
        `update accounts set status = 'limited', note = $2, status_changed_at = now() where id = $1`,
        [accountId, 'X заблокировал этот аккаунт (suspended). Сбор с него не ведётся; подключите другой аккаунт.'],
      );
    }
    console.log(RESULT_NOTES[state]);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());

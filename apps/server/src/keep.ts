/**
 * Runs a program of this project and starts it again when it falls over: `tsx src/keep.ts src/worker.ts`.
 * A program that ended by itself (Ctrl+C, "another dispatcher is already running") is left alone, and so is
 * one that cannot get up at all: after a few quick falls in a row a person has to look at the window.
 * Started by Windows with nobody at a window (see scripts/autostart.ps1) it never gives up: a database that
 * comes up two minutes after the server would otherwise leave the panel down until somebody signs in.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const QUICK_MS = 30_000;
const QUICK_FALLS = 5;
/** With nobody to look: how often a program that cannot get up is tried again. */
const UNATTENDED_MS = 5 * 60_000;

/**
 * What to do after a fall. `quick`: how many times in a row it fell within half a minute of its start, this one included.
 * `unattended`: nobody sees the window, so there is nobody to wait for.
 */
export function afterFall(code: number | null, quick: number, unattended = false): { restartInMs: number } | 'stop' {
  if (code === 0) return 'stop';
  if (quick >= QUICK_FALLS) return unattended ? { restartInMs: UNATTENDED_MS } : 'stop';
  return { restartInMs: Math.min(60_000, 5_000 * 2 ** Math.max(0, quick - 1)) };
}

async function keep(args: string[]): Promise<number> {
  // Ctrl+C reaches every program of the window; this one waits for the other to finish its work.
  let asked = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => (asked = true));
  const say = (text: string) => console.error(`${new Date().toISOString()} [присмотр] ${text}`);
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

  let quick = 0;
  for (;;) {
    const started = Date.now();
    const code = await new Promise<number | null>((resolve) => {
      const child = spawn(process.execPath, ['--import', tsx, ...args], { stdio: 'inherit' });
      child.on('error', () => resolve(1));
      child.on('exit', (c) => resolve(c));
    });
    if (asked) return code ?? 0;
    quick = Date.now() - started < QUICK_MS ? quick + 1 : 0;
    // Under the scheduled task the output goes to a file, not to a window.
    const next = afterFall(code, quick, !process.stdout.isTTY);
    if (next === 'stop') {
      if (code !== 0) say(`${args[0]} не поднимается, ошибка выше. Исправьте её и запустите заново.`);
      return code ?? 1;
    }
    say(`${args[0]} упал (код ${code}), запускаю снова через ${next.restartInMs / 1000} с`);
    await new Promise((r) => setTimeout(r, next.restartInMs));
    if (asked) return code ?? 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await keep(process.argv.slice(2));
}

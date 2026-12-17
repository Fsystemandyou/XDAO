/**
 * Copies everything a process prints to a file in the logs folder, so that what
 * happened can be read later without the window it happened in:
 *   logs/worker.log, logs/agent.log
 *
 * The window keeps showing the same lines. Writing the file must never break the
 * work itself: any trouble with the file is swallowed.
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { format } from 'node:util';

/** A log this big is set aside as "<name>.1.log", when the process starts and while it runs: it may run for months. */
const MAX_BYTES = 5 * 1024 * 1024;

const STARTS_WITH_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

/** Every line in the file starts with the time; lines that already carry it are left as they are. */
export function stamped(text: string, now: Date = new Date()): string {
  const time = now.toISOString();
  return text
    .split(/\r?\n/)
    .map((line) => (STARTS_WITH_TIME.test(line) ? line : `${time} ${line}`))
    .join('\n');
}

function setAside(dir: string, name: string): void {
  const file = join(dir, `${name}.log`);
  try {
    if (statSync(file).size > MAX_BYTES) renameSync(file, join(dir, `${name}.1.log`));
  } catch {
    // No file yet, or somebody is reading it: next time.
  }
}

/** Lines between two looks at the size of the file. */
const LOOK_EVERY = 500;

/**
 * From now on console.log, console.info, console.warn and console.error also append to
 * `<dir>/<name>.log`. Returns the path of the file, or null if the folder cannot be used.
 */
export function logToFile(dir: string, name: string): string | null {
  const file = join(dir, `${name}.log`);
  try {
    mkdirSync(dir, { recursive: true });
    setAside(dir, name);
    appendFileSync(file, `${stamped(`---- запуск (${name}, процесс ${process.pid}) ----`)}\n`, 'utf8');
  } catch {
    return null;
  }

  let lines = 0;
  const write = (args: unknown[]) => {
    try {
      if (++lines % LOOK_EVERY === 0) setAside(dir, name);
      appendFileSync(file, `${stamped(format(...args))}\n`, 'utf8');
    } catch {
      // A full disk or a locked file must not stop the dispatcher or an agent.
    }
  };

  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      original(...args);
      write(args);
    };
  }
  // A crash is printed by Node itself, past console: note it in the file too. This only observes.
  process.on('uncaughtExceptionMonitor', (err) => write([`необработанная ошибка: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`]));
  return file;
}

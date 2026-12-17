/**
 * Web search without a model: the ddgs library (https://github.com/deedy5/ddgs) in a Python of its own.
 * WEB_SEARCH_PYTHON in .env is the path to that Python; empty = no such search, the model then looks itself.
 *
 * Few requests, one after another, from this server's own address. A search engine that stops
 * answering is left alone for a while, not asked from somewhere else.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { config } from '../config';
import { killTree } from '../killtree';

export interface WebResult {
  title: string;
  url: string;
  body: string;
}

const PAUSE_MS = 8000;
/** More than this in an hour and the search engine stops answering (seen on 17.12.2026 after about a hundred). */
const PER_HOUR = 30;
const TIMEOUT_MS = 40_000;
/** So many searches in a row with nothing found mean a refusal rather than rare questions. */
const EMPTY_IN_A_ROW = 4;
const REST_MS = 30 * 60_000;

const SCRIPT = fileURLToPath(new URL('./search.py', import.meta.url));

/** The library gets what a program needs to start, and none of the panel's own settings. */
function bareEnv(): NodeJS.ProcessEnv {
  const keep = ['SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'PATH', 'HOME', 'LANG'];
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => keep.includes(name.toUpperCase())));
}

function ask(query: string, max: number): Promise<WebResult[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(config.webSearchPython, ['-I', SCRIPT], { windowsHide: true, env: bareEnv() });
    let out = '';
    let err = '';
    const timer = setTimeout(() => killTree(child), TIMEOUT_MS);
    child.stdout.setEncoding('utf8').on('data', (c: string) => (out += c));
    child.stderr.setEncoding('utf8').on('data', (c: string) => (err += c));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`Не удалось запустить ${config.webSearchPython}: ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`ddgs: ${err.trim().split('\n').pop()?.slice(0, 200) || `код ${code}`}`));
      try {
        resolve(JSON.parse(out) as WebResult[]);
      } catch {
        reject(new Error('ddgs: ответ не прочитался'));
      }
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(JSON.stringify({ query, max, backend: config.webSearchBackend }));
  });
}

let last: Promise<unknown> = Promise.resolve();
let nextAt = 0;
let empty = 0;
let restUntil = 0;

const asked: number[] = [];

export function webSearchReady(): boolean {
  while (asked.length > 0 && asked[0]! < Date.now() - 3_600_000) asked.shift();
  return config.webSearchPython !== '' && Date.now() >= restUntil && asked.length < PER_HOUR;
}

/** Never throws: a search that failed has found nothing, and the caller has another way. */
export function searchWeb(query: string, max = 8): Promise<WebResult[]> {
  const mine = last.then(async () => {
    if (!webSearchReady()) return [];
    await new Promise((r) => setTimeout(r, Math.max(0, nextAt - Date.now())));
    let found: WebResult[] = [];
    asked.push(Date.now());
    try {
      found = await ask(query, max);
    } catch (err) {
      console.error(`[поиск] ${err instanceof Error ? err.message : String(err)}`);
    }
    nextAt = Date.now() + PAUSE_MS;
    empty = found.length > 0 ? 0 : empty + 1;
    if (empty >= EMPTY_IN_A_ROW) {
      empty = 0;
      restUntil = Date.now() + REST_MS;
      console.error('[поиск] поисковик не отвечает, пауза 30 минут; факты пока собирает ИИ');
    }
    return found;
  });
  last = mine;
  return mine;
}

/**
 * Speech recognised on this server (whisper.cpp, nothing leaves the machine): for the operator's own files and
 * recordings, which have no subtitles. About 11 seconds of work for every 30 seconds of speech.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { constants, setPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseWhisper, type Segment } from '@xdao/shared';
import { toolEnv } from '../childenv';
import { config } from '../config';
import { killTree } from '../killtree';
import { run } from './cutter';

export interface Heard { language: string | null; segments: Segment[] }

/** Half of the machine: the panel, the database and the cutting go on beside it. */
const THREADS = 8;
/** Longer files are not listened to whole: half an hour of speech is ten minutes of work. */
export const HEAR_MAX_S = 30 * 60;

export const canHear = (): boolean => existsSync(config.whisperCommand) && existsSync(config.whisperModel);

/** One at a time, but a clip does not wait for somebody's half an hour: texts and checks would stand still behind it. */
const lines = { short: Promise.resolve() as Promise<unknown>, long: Promise.resolve() as Promise<unknown> };
const SHORT_S = 150;
const ASK_MS = 3000;

/**
 * The words of a file with their times. Throws when a tool fails.
 * "wanted" throws when the operator has taken the work back: it is asked before the start and every few seconds, and the program is closed.
 */
export function hear(path: string, lengthS: number, wanted: () => Promise<void> = async () => undefined, upToS = HEAR_MAX_S): Promise<Heard> {
  const lane = lengthS <= SHORT_S ? 'short' : 'long';
  const work = lines[lane].then(async () => {
    await wanted();
    return listen(path, lengthS, wanted, upToS);
  });
  lines[lane] = work.catch(() => undefined);
  return work;
}

async function listen(path: string, lengthS: number, wanted: () => Promise<void>, upToS: number): Promise<Heard> {
  const dir = await mkdtemp(join(tmpdir(), 'xdao-hear-'));
  try {
    const sound = join(dir, 'sound.wav');
    const made = await run(config.ffmpegCommand, ['-v', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file', '-i', path, '-vn', '-sn', '-dn', '-ac', '1', '-ar', '16000', '-t', String(Math.min(upToS, HEAR_MAX_S)), sound], 5 * 60_000, 'FFMPEG_COMMAND');
    if (made.code !== 0 || !existsSync(sound)) throw new Error('Звук файла не прочитался.');
    const out = join(dir, 'said');
    await new Promise<void>((resolve, reject) => {
      const child = spawn(config.whisperCommand, ['-m', config.whisperModel, '-f', sound, '-t', String(THREADS), '-l', 'auto', '-ojf', '-of', out, '-np'], { windowsHide: true, env: toolEnv(), stdio: 'ignore' });
      if (child.pid) {
        try {
          setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
        } catch {
          // Then it works at the ordinary priority.
        }
      }
      let dropped: unknown = null;
      const ask = setInterval(() => void wanted().catch((err: unknown) => {
        dropped ??= err;
        killTree(child);
      }), ASK_MS);
      const timer = setTimeout(() => killTree(child), 60_000 + Math.min(lengthS, HEAR_MAX_S) * 1500);
      child.on('error', (err) => {
        clearTimeout(timer);
        clearInterval(ask);
        reject(new Error(`Распознавание речи не запустилось: ${err.message}`));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        clearInterval(ask);
        if (dropped) reject(dropped);
        else if (code === 0) resolve();
        else reject(new Error(`Распознавание речи не удалось (код ${code}).`));
      });
    });
    return parseWhisper(JSON.parse(await readFile(`${out}.json`, 'utf8')));
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

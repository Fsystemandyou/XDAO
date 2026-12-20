/** Everything needed to post one hero, as one archive: the clip, the text, a note with the sources. */
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { clock, fileSlug, isOwnFile, recordSource, timecodes, watchUrl } from '@xdao/shared';
import { clipsDir } from '../clips/cutter';
import { pool } from '../db';
import { zipStore } from '../zip';

export interface ClipFile {
  path: string;
  bytes: number;
}

/** Where the ready file of a clip lies, or null when there is none. */
export async function clipFile(clipId: number): Promise<ClipFile | null> {
  const { rows } = await pool.query<{ file_name: string | null; file_bytes: string | null }>(
    `select file_name, file_bytes from clips where id = $1 and file_state = 'ready'`,
    [clipId],
  );
  const row = rows[0];
  if (!row?.file_name) return null;
  // The name is made by the server, but it still never leaves the clips folder.
  return { path: join(clipsDir(), basename(row.file_name)), bytes: Number(row.file_bytes ?? 0) };
}

/** The name under which the browser saves the clip: the hero, not a number. */
export async function clipFileName(clipId: number): Promise<string> {
  const { rows } = await pool.query<{ name: string }>('select c.name from clips k join candidates c on c.id = k.candidate_id where k.id = $1', [clipId]);
  return `${fileSlug(rows[0]?.name ?? '')}.mp4`;
}

export async function buildPackage(candidateId: number): Promise<{ name: string; zip: Buffer } | null> {
  const { rows } = await pool.query<{
    name: string;
    story: string;
    post_text: string | null;
    clip_id: number | null;
    youtube_id: string | null;
    start_s: number | null;
    end_s: number | null;
    title: string | null;
    file_state: string | null;
    sources: { url: string }[];
  }>(
    `select c.name, c.story, c.post_text, k.id as clip_id, k.youtube_id, k.start_s, k.end_s, k.title, k.file_state,
            coalesce((select jsonb_agg(jsonb_build_object('url', s.url) order by s.id)
                        from candidate_sources s where s.candidate_id = c.id), '[]'::jsonb) as sources
       from candidates c
       left join lateral (
         select * from clips k where k.candidate_id = c.id and k.verdict = 'ok' order by k.id limit 1) k on true
      where c.id = $1 and c.status = 'accepted'`,
    [candidateId],
  );
  const c = rows[0];
  if (!c) return null;

  const slug = fileSlug(c.name);
  const entries: { name: string; data: Buffer }[] = [];

  const file = c.clip_id !== null && c.file_state === 'ready' ? await clipFile(c.clip_id) : null;
  if (file) entries.push({ name: `${slug}.mp4`, data: await readFile(file.path) });
  if (c.post_text) entries.push({ name: `${slug}.txt`, data: Buffer.from(c.post_text + '\n', 'utf8') });
  if (entries.length === 0) return null;

  const info = [
    `Герой: ${c.name}`,
    `История: ${c.story}`,
    c.youtube_id && c.start_s !== null && c.end_s !== null
      ? `Исходный ролик: ${recordSource(c.youtube_id) ? `${watchUrl(recordSource(c.youtube_id)!.youtubeId, recordSource(c.youtube_id)!.startS)} (${c.title ?? 'без названия'}), записан из плеера` : isOwnFile(c.youtube_id) ? 'ваш файл' : `${watchUrl(c.youtube_id, c.start_s)} (${c.title ?? 'без названия'})`}${recordSource(c.youtube_id) ? `, длина ${clock(c.end_s - c.start_s)}` : `, отрезок ${timecodes(c.start_s, c.end_s)}`}`
      : 'Клипа нет.',
    'Источники:',
    ...c.sources.map((s) => `  ${s.url}`),
    '',
    'Перед публикацией проверьте текст по источникам и посмотрите клип.',
  ].join('\n');
  // Not for posting: starts with an underscore so it sorts apart from the two files that are.
  entries.push({ name: `_о-материале.txt`, data: Buffer.from(info + '\n', 'utf8') });

  return { name: `${slug}.zip`, zip: zipStore(entries) };
}

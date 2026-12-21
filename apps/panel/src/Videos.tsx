/** The tab "Видео": a video by a link to a post or from the computer, the operator's settings, a real frame with them, and the finished MP4. */
import {
  BIO_PRESETS, bioPeople, bioPerson, type BioPerson, bioRanges, bioRangesText, clock, clockExact, DEFAULT_HEIGHT, EDIT_LIMITS, editLength, editProblem, HOOK_IDEAS, HOOK_MAX, HOOK_SECONDS, HOOK_TONES, hookProblem, JOIN_MAX, LOGO_MAX_BYTES, LOGO_SIZE, lookOf, parseEvery, parseStretches, parseTyped, parseVideoEdit, parseVideoSite, parseYouTubeId, PARTS_ASK_OVER, partsOf, PLAIN_EDIT, PRESET_NAME_MAX, SPLIT_EVERY_S, splitEvery, TITLE_MAX, VIDEO_HEIGHTS, VIDEO_PRESETS, VIDEO_STEPS, withPreset, X_VIDEO,
  type EditLook, type HelperState, type HookText, type HookTone, type VideoEdit, type VideoItem, type VideosResponse,
} from '@xdao/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { addVideoClip, addVideoFile, addVideoLink, askVideo, askVideoHook, bioScanVideo, cancelVideo, dropVideoPreset, fetchVideos, joinVideos, logoUrl, mp3Url, partsZipUrl, removeVideo, resetVideo, saveVideoPreset, splitVideo, uploadLogo, videoPreviewUrl, videoUrl } from './api';
import { PLACES, Slider, useSettled } from './ClipStyler';
import { forgetTyped, leaveTyped, useKept, useTyped } from './kept';
import { go, idOf, leave, type Route } from './route';
import { YoutubeAccess } from './Youtube';
import { FAILED, useAsk, useNewest, useRefresh } from './Writing';

const megabytes = (bytes: number) => `${(bytes / 1_048_576).toFixed(1).replace('.', ',')} МБ`;
const message = (err: unknown) => (err instanceof Error ? err.message : FAILED);
/** 1 часть, 2 части, 5 частей. */
const parts = (n: number) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'часть' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'части' : 'частей'}`;
const ready = (v: VideoItem) => v.source !== null && v.work === null;

export function Videos({ route }: { route: Route }) {
  const [data, setData] = useState<VideosResponse | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const newest = useNewest();
  const load = useCallback(() => {
    const isNewest = newest();
    return fetchVideos()
      .then((d) => {
        if (!isNewest()) return;
        setData(d);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (isNewest()) setProblem(message(err));
      });
  }, [newest]);
  useEffect(() => void load(), [load]);
  useRefresh(load, Boolean(data?.videos.some((v) => v.work)));

  const openId = idOf(route[1]);
  const open = data?.videos.find((v) => v.id === openId);
  const top = data?.videos.filter((v) => v.partOf === null) ?? [];
  /** Videos marked to be joined, in the order they were marked; null when nothing is being joined. */
  const [picked, setPicked] = useState<number[] | null>(null);
  const joining = useAsk(load);
  const pick = (id: number) => setPicked((p) => (p ? (p.includes(id) ? p.filter((x) => x !== id) : p.length < JOIN_MAX ? [...p, id] : p) : p));
  return (
    <main className="page">
      <div className="title-row">
        <h1>Видео</h1>
        <p className="title-count">Уникализатор: вставьте ссылку и правьте здесь же. Порезать, склеить, смонтировать, хук, BIO-SCAN и GAME-SCAN — внутри ролика. Хранится месяц.</p>
      </div>
      {problem && <p className="run-note is-error">{problem}</p>}
      {openId !== null && data ? (
        <>
          <button type="button" className="btn video-back" onClick={() => leave(['videos'])}>
            ← Все видео
          </button>
          {open ? <One key={open.id} v={open} data={data} onChange={load} /> : <p className="empty">Этого видео здесь уже нет.</p>}
        </>
      ) : (
        <>
          <Add helper={data?.helper ?? null} onAdded={load} />
          {data && top.length === 0 && <p className="empty">Пока пусто. Вставьте ссылку на ролик или загрузите файл.</p>}
          {top.filter(ready).length >= 2 && (
            <div className="post-buttons video-join">
              {picked === null ? (
                <button type="button" className="btn" onClick={() => setPicked([])}>
                  Склеить ролики
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-solid"
                    disabled={joining.busy || picked.length < 2}
                    onClick={() =>
                      void joining.ask(async () => {
                        const got = await joinVideos(picked);
                        if (typeof got === 'string') return got;
                        setPicked(null);
                        go(['videos', got.id]);
                        return null;
                      })
                    }
                  >
                    {picked.length < 2 ? 'Отметьте ролики' : `Склеить ${picked.length}`}
                  </button>
                  <button type="button" className="btn" onClick={() => setPicked(null)}>
                    Отмена
                  </button>
                  <span className="row-meta">Нажимайте ролики в том порядке, в каком их склеить. Берётся готовый ролик, если он сделан, иначе исходник.</span>
                </>
              )}
              {joining.problem && <p className="run-note is-error">{joining.problem}</p>}
            </div>
          )}
          {top.length > 0 && (
            <ul className="video-list">
              {top.map((v) => {
                const n = picked?.indexOf(v.id) ?? -1;
                const count = data!.videos.filter((p) => p.partOf === v.id).length;
                return (
                  <li key={v.id}>
                    <button
                      type="button"
                      className={n >= 0 ? 'video-tile is-picked' : 'video-tile'}
                      aria-pressed={picked ? n >= 0 : undefined}
                      disabled={picked !== null && !ready(v)}
                      onClick={() => (picked ? pick(v.id) : go(['videos', v.id]))}
                    >
                      <span className="video-still">
                        {v.source && <img src={videoUrl(v.id, 'poster')} alt="" loading="lazy" />}
                        {v.source && <span className="clip-length">{clock(Math.max(1, Math.round(v.source.durationS)))}</span>}
                        {n >= 0 && <span className="video-pick">{n + 1}</span>}
                      </span>
                      <b>{v.name}</b>
                      <span className="row-meta">
                        {stateOf(v)}
                        {count > 0 && ` · ${parts(count)}`}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </main>
  );
}

function stateOf(v: VideoItem): string {
  if (v.work) return !v.work.running ? 'в очереди' : `${{ away: 'качается с YouTube', link: 'качается по ссылке', fetch: 'загружается', hook: 'строится хук', make: 'делается', split: 'режется на части', join: 'склеивается', scan: 'рисуется BIO-SCAN' }[v.work.kind]}${v.work.percent === null ? '' : `, ${v.work.percent}%`}`;
  if (v.result) return `готово, ${megabytes(v.result.bytes)}`;
  return v.error ? 'не вышло' : 'ждёт настроек';
}

function Add({ helper, onAdded }: { helper: HelperState | null; onAdded: () => void }) {
  const [url, setUrl] = useTyped('video-link');
  const [times, setTimes] = useTyped('video-times');
  const [share, setShare] = useState<number | null>(null);
  const [height, setHeight] = useKept('video-height', String(DEFAULT_HEIGHT));
  const { busy, problem, ask } = useAsk(onAdded);
  const stretches = times?.trim() ? parseStretches(times) : null;
  const stretch = stretches?.length === 1 ? stretches[0]! : null;
  const unread = Boolean(times?.trim()) && !stretches;
  const youtube = parseYouTubeId(url ?? '') !== null;
  const site = parseVideoSite(url ?? '');
  /** Several stretches of one YouTube video: each comes as a video of its own, and nothing else is downloaded. */
  const many = (stretches?.length ?? 0) > 1;
  const tooMany = many && !youtube;
  /** «Скачать файлом»: the videos asked for to land on this computer as soon as the server has them. */
  const [wanted, setWanted] = useState<number[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (wanted.length === 0) return;
    const timer = setInterval(() => {
      void fetchVideos().then(
        (d) => {
          const left: number[] = [];
          for (const id of wanted) {
            const v = d.videos.find((x) => x.id === id);
            if (v?.source) {
              const link = document.createElement('a');
              link.href = `${videoUrl(id, 'source')}&download=1`;
              link.download = '';
              link.click();
            } else if (v && !v.work && v.error) setFailed(v.error);
            else if (v) left.push(id);
          }
          if (left.length !== wanted.length) setWanted(left);
        },
        () => undefined,
      );
    }, 2000);
    return () => clearInterval(timer);
  }, [wanted]);
  const asFile = () =>
    void ask(async () => {
      setFailed(null);
      const ids: number[] = [];
      for (const [i, s] of (many && youtube ? stretches! : [youtube ? stretch : null]).entries()) {
        const got = await addVideoLink(url ?? '', s, many && s ? `${url?.trim()} · отрезок ${i + 1} (${clock(s.startS)}${s.endS === null ? '' : `-${clock(s.endS)}`})`.replace(/^https?:\/\/(www\.)?/, '') : undefined, Number(height));
        if (typeof got === 'string') return got;
        ids.push(got.id);
      }
      setWanted((was) => [...was, ...ids]);
      onAdded();
      return null;
    });
  const open = (send: () => Promise<{ id: number } | string>, cut = false) =>
    ask(async () => {
      const got = await send();
      if (typeof got === 'string') return got;
      // From YouTube only the stretch itself comes: there is nothing left to cut off.
      if (cut) setTimes(null);
      else if (stretch) {
        leaveTyped(editKey(got.id), (now) => JSON.stringify({ ...(readEdit(now) ?? PLAIN_EDIT), ...stretch }));
        setTimes(null);
      }
      go(['videos', got.id]);
      return null;
    });
  return (
    <section className="block">
      <form
        className="posted-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (many && youtube) {
            void ask(async () => {
              for (const [i, s] of stretches!.entries()) {
                const got = await addVideoLink(url ?? '', s, `${url?.trim()} · отрезок ${i + 1} (${clock(s.startS)}${s.endS === null ? '' : `-${clock(s.endS)}`})`.replace(/^https?:\/\/(www\.)?/, ''), Number(height));
                if (typeof got === 'string') return got;
              }
              setUrl(null);
              setTimes(null);
              return null;
            });
            return;
          }
          void open(async () => {
            const got = await addVideoLink(url ?? '', youtube ? stretch : null, undefined, Number(height));
            if (typeof got !== 'string') setUrl(null);
            return got;
          }, youtube);
        }}
      >
        <input type="url" required placeholder="Ссылка: YouTube, X, TikTok, Instagram, VK…" aria-label="Ссылка на ролик" value={url ?? ''} onChange={(e) => setUrl(e.target.value || null)} />
        <input className="video-times" placeholder="0:15-1:20, 2:00-2:30" aria-label="Таймкоды отрезка, необязательно" aria-invalid={unread} value={times ?? ''} onChange={(e) => setTimes(e.target.value || null)} />
        <button type="submit" className="btn btn-solid" disabled={busy || unread || tooMany || !url?.trim()}>
          {many && youtube ? `В уникализатор: ${stretches!.length}` : 'В уникализатор'}
        </button>
        <button type="button" className="btn" disabled={busy || unread || tooMany || !url?.trim() || wanted.length > 0} title="Файл придёт на этот компьютер, ролик останется и в списке" onClick={asFile}>
          {wanted.length > 0 ? 'Качается…' : 'Скачать файлом'}
        </button>
        <label className="btn file-btn" aria-disabled={busy || unread}>
          {share === null ? 'Загрузить файл' : share < 100 ? `Загружаю… ${share}%` : 'Проверяю файл…'}
          <input
            type="file"
            accept="video/*,.mkv,.avi,.mov"
            disabled={busy || unread}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = ''; // The same file chosen again must count as a choice.
              if (!file) return;
              setShare(0);
              void open(() => addVideoFile(file, setShare)).finally(() => setShare(null));
            }}
          />
        </label>
      </form>
      {(youtube || site) && (
        <div className="views" aria-label="Качество">
          {VIDEO_HEIGHTS.map((h) => (
            <button key={h} type="button" className={Number(height) === h ? 'chip is-on' : 'chip'} aria-pressed={Number(height) === h} onClick={() => setHeight(String(h))}>
              {h === 2160 ? '4K' : `${h}p`}
            </button>
          ))}
          <span className="row-meta">качество, не выше; если такого нет, возьмётся ближайшее</span>
        </div>
      )}
      <p className="story-note">Таймкоды по желанию: «0:15-1:20» или «0:15», тогда до конца. С YouTube можно сразу несколько: «0:15-0:45, 1:00-1:12», придёт только эти куски.</p>
      {tooMany && <p className="run-note is-error">Несколько отрезков сразу берутся только с YouTube. Скачайте ролик целиком и порежьте его по таймкодам.</p>}
      {helper !== null && <YoutubeAccess state={helper} onChange={onAdded} />}
      {unread && <p className="run-note is-error">Таймкоды не читаются. Нужно так: 0:15-1:20</p>}
      {wanted.length > 0 && <p className="story-note">Файл скачается на компьютер сам, как только сервер его получит. Не уходите с вкладки «Видео», пока он не скачается.</p>}
      {failed && <p className="run-note is-error">{failed}</p>}
      {problem && <p className="run-note is-error">{problem}</p>}
    </section>
  );
}

function Working({ v, work, helper, onChange }: { v: VideoItem; work: NonNullable<VideoItem['work']>; helper: HelperState; onChange: () => void }) {
  const { busy, problem, ask } = useAsk(onChange);
  const steps = VIDEO_STEPS[work.kind];
  // Without subtitles there is nothing to listen to: one step, not two.
  const shown = work.kind === 'make' && !v.edit?.subtitles ? steps.slice(-1) : [...steps];
  const step = Math.max(0, work.step - (steps.length - shown.length));
  if (work.kind === 'away' && v.cut) {
    return (
      <div className="video-away">
        {/* A frame and not the player: many owners (leagues, studios) forbid playing their videos on other sites. */}
        <a className="video-away-shot" href={v.sourceUrl ?? undefined} target="_blank" rel="noreferrer">
          <img src={`https://i.ytimg.com/vi/${v.cut.youtubeId}/hqdefault.jpg`} alt="" />
          <span>
            {clock(v.cut.startS)}
            {v.cut.endS !== null ? `-${clock(v.cut.endS)}` : ', до конца'} · открыть на YouTube
          </span>
        </a>
        <div>
          <p role="status">
            <b>{work.running ? 'Сервер берёт этот отрезок с YouTube…' : helper === 'none' ? 'Файл не скачается, пока сервер не вошёл в YouTube' : helper === 'asleep' ? 'Mac не отвечает: включите его, и отрезок скачается' : 'Отрезок в очереди у сервера, придёт за минуту-две'}</b>
          </p>
          <p className="story-note">На ваш компьютер ничего не качается: отрезок нужен серверу, чтобы его монтировать. Обычно 10–30 секунд, потом настройки уникализатора откроются здесь сами. Не отменяйте, просто подождите.</p>
          {helper === 'none' && <YoutubeAccess state={helper} onChange={onChange} />}
          <button type="button" className="btn" disabled={busy} onClick={() => void ask(() => cancelVideo(v.id))}>
            Отменить
          </button>
          {problem && <p className="run-note is-error">{problem}</p>}
        </div>
      </div>
    );
  }
  return (
    <div className="progress" role="status">
      <div className="progress-head">
        {work.running ? shown[step] : 'В очереди'}
        <span>{!work.running ? 'ждёт' : work.percent === null ? 'идёт' : `${work.percent}%`}</span>
      </div>
      <div className="progress-bar" aria-hidden="true">
        {shown.map((s, i) => (
          <i key={s} className={!work.running ? undefined : i < step ? 'is-done' : i === step ? 'is-now' : undefined} />
        ))}
      </div>
      <p className="row-meta">Страницу можно закрыть, работа не прервётся.</p>
      <button type="button" className="btn" disabled={busy} onClick={() => void ask(() => cancelVideo(v.id))}>
        Отменить
      </button>
      {problem && <p className="run-note is-error">{problem}</p>}
    </div>
  );
}

function One({ v, data, onChange }: { v: VideoItem; data: VideosResponse; onChange: () => void }) {
  const { busy, problem, ask } = useAsk(onChange);
  const [sure, setSure] = useState(false);
  const [edit, set, forgetEdit, typed] = useEdit(v);
  // Drawn anew after a reset, so that what was typed for the hook is read again: it is gone.
  const [round, setRound] = useState(0);
  const forget = () => {
    forgetEdit();
    forgetTyped(`hook:${v.id}`);
    forgetTyped(`hook-taken:${v.id}`);
    setRound(round + 1);
  };
  const children = data.videos.filter((p) => p.partOf === v.id);
  const parent = v.partOf === null ? null : data.videos.find((p) => p.id === v.partOf);
  return (
    <>
      <div className="video-head">
        <h2>{v.name}</h2>
        {v.source && (
          <span className="row-meta">
            {v.source.width}×{v.source.height}, {clock(v.source.durationS)}
            {!v.source.hasAudio && ', без звука'}
          </span>
        )}
        {v.sourceUrl && (
          <a className="link-btn" href={v.sourceUrl} target="_blank" rel="noreferrer">
            {parseYouTubeId(v.sourceUrl) ? 'Открыть ролик' : 'Открыть пост'}
          </a>
        )}
        {parent && (
          <button type="button" className="link-btn" onClick={() => go(['videos', parent.id])}>
            Весь ролик и другие части
          </button>
        )}
        {v.source && (
          <a className="link-btn" href={`${videoUrl(v.id, 'source')}&download=1`} download>
            Скачать исходник MP4
          </a>
        )}
        {v.source?.hasAudio && (
          <a className="link-btn" href={mp3Url(v.id, 'source')} download>
            Только звук MP3
          </a>
        )}
        <Reset v={v} busy={busy} ask={ask} forget={forget} typed={typed} />
        <button type="button" className="quiet-btn" disabled={busy} onBlur={() => setSure(false)} onClick={() => (sure ? void ask(() => removeVideo(v.id)).then((ok) => ok && go(['videos'], { replace: true })) : setSure(true))}>
          {sure ? 'Точно убрать видео и результат?' : 'Убрать'}
        </button>
      </div>
      {problem && <p className="run-note is-error">{problem}</p>}
      {v.work && <Working v={v} work={v.work} helper={data.helper} onChange={onChange} />}
      {v.error && <p className={v.result || v.source ? 'run-note is-warn' : 'run-note is-error'}>{v.error}</p>}
      {v.result && !v.work && (
        <section className="block video-result">
          <h3 className="block-title">Готовый ролик</h3>
          <video key={v.result.name} src={videoUrl(v.id, 'result', v.result.name)} controls playsInline preload="metadata" />
          <div className="post-buttons">
            <a className="btn btn-solid" href={`${videoUrl(v.id, 'result', v.result.name)}&download=1`} download>
              Скачать MP4
            </a>
            {v.source?.hasAudio && (v.edit?.volume ?? 100) > 0 && (
              <a className="btn" href={mp3Url(v.id, 'result')} download>
                MP3
              </a>
            )}
            <span className="row-meta">
              {v.result.width}×{v.result.height}, {clockExact(Math.round(v.result.durationS * 10) / 10)}, {megabytes(v.result.bytes)}
            </span>
          </div>
        </section>
      )}
      {children.length > 0 && <Parts v={v} parts={children} />}
      {v.source && <Editor key={round} v={v} source={v.source} data={data} edit={edit} set={set} onChange={onChange} />}
      {v.source && <BioScan v={v} source={v.source} data={data} onChange={onChange} />}
      {v.source && <Split v={v} source={v.source} data={data} edit={edit} onChange={onChange} />}
    </>
  );
}

const editKey = (id: number) => `video:${id}`;

/** A spoiled record of settings is not taken. */
function readEdit(typed: string | null): VideoEdit | null {
  try {
    return typed ? parseVideoEdit(JSON.parse(typed)) : null;
  } catch {
    return null;
  }
}

/** Settings being chosen outlive a reload; without them the settings of the last result stay. The third: forget the typed ones. */
function useEdit(v: VideoItem): [VideoEdit, (part: Partial<VideoEdit>) => void, () => void, boolean] {
  const [typed, setTyped] = useTyped(editKey(v.id));
  const edit = readEdit(typed) ?? v.edit ?? PLAIN_EDIT;
  return [edit, (part) => setTyped(JSON.stringify({ ...edit, ...part })), () => setTyped(null), readEdit(typed) !== null];
}

/** Takes the video back to the source: the made one, the hook and every setting go. Asks once more before it does. */
function Reset({ v, busy, ask, forget, typed }: { v: VideoItem; busy: boolean; ask: (run: () => Promise<string | null>) => Promise<boolean>; forget: () => void; typed: boolean }) {
  const [sure, setSure] = useState(false);
  const onServer = v.result !== null || v.edit !== null || v.hook !== null;
  if (!v.source || (!onServer && !typed)) return null;
  const run = async () => {
    const ok = onServer ? await ask(() => resetVideo(v.id)) : true;
    if (ok) forget();
    setSure(false);
  };
  return (
    <button
      type="button"
      className="quiet-btn"
      disabled={busy || v.work !== null}
      title={v.work ? 'Сейчас над видео идёт работа' : 'Готовый ролик, хук и все настройки уберутся, исходник останется'}
      onBlur={() => setSure(false)}
      onClick={() => (sure ? void run() : setSure(true))}
    >
      {sure ? `Точно сбросить${v.result ? ' и удалить готовый ролик' : ''}?` : 'Сбросить к исходнику'}
    </button>
  );
}

function Choice<T extends string>({ value, options, onChange }: { value: T; options: { id: T; name: string; off?: boolean }[]; onChange: (v: T) => void }) {
  return (
    <div className="views">
      {options.map((o) => (
        <button key={o.id} type="button" className={value === o.id ? 'chip is-on' : 'chip'} aria-pressed={value === o.id} disabled={o.off} onClick={() => onChange(o.id)}>
          {o.name}
        </button>
      ))}
    </div>
  );
}

/** A time that can be typed; it counts when the field is left or Enter is pressed. */
function Time({ label, value, empty = '', onChange }: { label: string; value: number | null; empty?: string; onChange: (s: number | null) => void }) {
  const [text, setText] = useState<string | null>(null);
  const wrong = text !== null && text.trim() !== '' && parseTyped(text) === null;
  const done = () => {
    if (text !== null && !wrong) onChange(text.trim() === '' ? null : parseTyped(text));
    setText(null);
  };
  return (
    <label>
      {label}
      <input inputMode="decimal" placeholder={empty} aria-invalid={wrong} value={text ?? (value === null ? '' : clockExact(value))} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => e.key === 'Enter' && done()} />
    </label>
  );
}

const FRAMES: { id: VideoEdit['frame']; name: string }[] = [
  { id: 'source', name: 'как в ролике' },
  { id: 'vertical', name: 'вертикальный 9:16' },
  { id: 'square', name: 'квадрат 1:1' },
];

function Editor({ v, source, data, edit, set, onChange }: { v: VideoItem; source: NonNullable<VideoItem['source']>; data: VideosResponse; edit: VideoEdit; set: (part: Partial<VideoEdit>) => void; onChange: () => void }) {
  const { busy, problem, ask } = useAsk(onChange);
  const player = useRef<HTMLVideoElement>(null);
  /** Some files (mkv, avi) the browser cannot show, and the server still edits them. */
  const [playable, setPlayable] = useState(true);
  const [at, setAt] = useState(Math.min(edit.startS + (edit.hook ? 2 : 1), (edit.startS + source.durationS) / 2));
  const frame = useSettled(videoPreviewUrl(v.id, edit, at, data.logo), 300);
  const [broken, setBroken] = useState<string | null>(null);

  const moment = () => Math.round((playable && player.current ? player.current.currentTime : at) * 10) / 10;
  /** Puts the player, and the frame with it, at a second of the source. */
  const look = (s: number) => {
    if (playable && player.current) player.current.currentTime = s;
    setAt(s);
  };
  const { resultS } = editLength(edit, source.durationS);
  /** Seconds of the source that X takes from an ordinary account at this speed. */
  const fitsX = Math.floor((X_VIDEO.maxSeconds * edit.speed) / 10) / 10;
  const wrong = editProblem(edit, source.durationS) ?? hookProblem(edit, v.hook, source.durationS);
  const narrower = edit.frame !== 'source' && Math.abs(source.width / source.height - (edit.frame === 'square' ? 1 : 9 / 16)) > 0.01;
  const lying = source.width / source.height > (edit.frame === 'square' ? 1 : 9 / 16);

  return (
    <section className="block styler video-editor">
      <div className="styler-view">
        {broken === frame ? <p className="run-note is-error">Кадр не получился.</p> : <img src={frame} alt="Кадр ролика с этими настройками" onError={() => setBroken(frame)} />}
        <p className="story-note">
          Так будет выглядеть кадр, на котором стоит плеер.{' '}
          <a className="link-btn" href={frame} download={`${v.name}.jpg`}>
            Скачать кадр
          </a>
        </p>
        {playable && <video ref={player} src={videoUrl(v.id, 'source')} controls playsInline preload="metadata" onLoadedMetadata={(e) => (e.currentTarget.currentTime = at)} onSeeked={() => setAt(moment())} onPause={() => setAt(moment())} onError={() => setPlayable(false)} />}
        {!playable && (
          <>
            <p className="story-note">Этот файл браузер показать не может, но панель с ним работает.</p>
            <Slider label="Секунда" value={Math.floor(at)} min={0} max={Math.max(1, Math.floor(source.durationS))} onChange={setAt} />
          </>
        )}
        <div className="video-stretch">
          <Time label="С" value={edit.startS} onChange={(s) => { const startS = s ?? 0; set({ startS, ...(edit.endS !== null && edit.endS <= startS ? { endS: null } : {}) }); look(startS); }} />
          <Time label="До" value={edit.endS} empty={clockExact(source.durationS)} onChange={(endS) => (endS === null || endS > edit.startS) && set({ endS })} />
        </div>
        <div className="views">
          <button type="button" className={edit.startS > 0 ? 'chip is-on' : 'chip'} onClick={() => { const startS = moment(); set({ startS, ...(edit.endS !== null && edit.endS <= startS ? { endS: null } : {}) }); }}>
            начало здесь{edit.startS > 0 ? `: ${clockExact(edit.startS)}` : ''}
          </button>
          <button type="button" className={edit.endS === null ? 'chip' : 'chip is-on'} onClick={() => { const endS = moment(); if (endS > 0) set({ endS, ...(edit.startS >= endS ? { startS: 0 } : {}) }); }}>
            конец здесь{edit.endS === null ? '' : `: ${clockExact(edit.endS)}`}
          </button>
          {edit.startS + fitsX < Math.min(edit.endS ?? Infinity, source.durationS) && (
            <button type="button" className="chip" title="Обычный аккаунт X принимает видео до 2:20" onClick={() => set({ endS: edit.startS + fitsX })}>
              обрезать до 2:20 для X
            </button>
          )}
          {(edit.startS > 0 || edit.endS !== null) && (
            <button type="button" className="chip" onClick={() => set({ startS: 0, endS: null })}>
              весь ролик
            </button>
          )}
        </div>
      </div>

      <div className="styler-controls">
        <HookPart v={v} edit={edit} set={set} canHook={data.canHook} canFace={data.canFace} onChange={onChange} show={look} />
        <Presets edit={edit} set={set} data={data} onChange={onChange} />

        <span className="foot-label">Кадр</span>
        <Choice value={edit.frame} options={FRAMES} onChange={(f) => set({ frame: f, shift: 50 })} />
        {narrower && (
          <Choice
            value={edit.fit}
            options={[
              { id: 'crop', name: 'обрезать' },
              { id: 'blur', name: 'целиком, фон размыт' },
            ]}
            onChange={(fit) => set({ fit })}
          />
        )}
        {narrower && edit.fit === 'crop' && <Slider label={lying ? 'Левее / правее' : 'Выше / ниже'} value={edit.shift} min={0} max={100} onChange={(shift) => set({ shift })} />}
        <Slider label="Приближение" value={edit.zoom} min={EDIT_LIMITS.zoom[0]} max={EDIT_LIMITS.zoom[1]} onChange={(zoom) => set({ zoom })} />
        <Slider label="Скорость, %" value={edit.speed} min={EDIT_LIMITS.speed[0]} max={EDIT_LIMITS.speed[1]} onChange={(speed) => set({ speed })} />
        <div className="views">
          <button type="button" className={edit.mirror ? 'chip is-on' : 'chip'} aria-pressed={edit.mirror} onClick={() => set({ mirror: !edit.mirror })}>
            отразить зеркально
          </button>
        </div>
        {edit.mirror && <p className="run-note is-warn">Надписи в самом ролике станут задом наперёд.</p>}

        <span className="foot-label">Картинка</span>
        <Slider label="Яркость" value={edit.brightness} min={-50} max={50} onChange={(brightness) => set({ brightness })} />
        <Slider label="Контраст" value={edit.contrast} min={-50} max={50} onChange={(contrast) => set({ contrast })} />
        <Slider label="Насыщенность" value={edit.saturation} min={-50} max={50} onChange={(saturation) => set({ saturation })} />
        <Slider label="Холоднее / теплее" value={edit.warmth} min={-50} max={50} onChange={(warmth) => set({ warmth })} />
        <Slider label="Оттенок, °" value={edit.hue} min={EDIT_LIMITS.hue[0]} max={EDIT_LIMITS.hue[1]} onChange={(hue) => set({ hue })} />
        <Slider label="Наклон, °" value={edit.tilt} min={EDIT_LIMITS.tilt[0]} max={EDIT_LIMITS.tilt[1]} onChange={(tilt) => set({ tilt })} />
        <Slider label="Резкость" value={edit.sharpness} min={0} max={100} onChange={(sharpness) => set({ sharpness })} />
        <Slider label="Зерно" value={edit.grain} min={0} max={100} onChange={(grain) => set({ grain })} />
        <Slider label="Виньетка" value={edit.vignette} min={0} max={100} onChange={(vignette) => set({ vignette })} />

        <span className="foot-label">Заголовок</span>
        <textarea className="video-title" rows={2} maxLength={TITLE_MAX} placeholder="Текст поверх ролика, можно в две строки" value={edit.title} onChange={(e) => set({ title: e.target.value })} />
        {edit.title.trim() && (
          <Choice
            value={edit.titlePlace}
            options={[
              { id: 'top', name: 'сверху' },
              { id: 'bottom', name: 'снизу' },
            ]}
            onChange={(titlePlace) => set({ titlePlace })}
          />
        )}
        {edit.title.trim() && (
          <Choice
            value={String(edit.titleS)}
            options={[
              { id: '0', name: 'весь ролик' },
              { id: '3', name: 'первые 3 с' },
              { id: '5', name: 'первые 5 с' },
            ]}
            onChange={(s) => set({ titleS: Number(s) })}
          />
        )}

        <span className="foot-label">Звук и конец</span>
        {source.hasAudio && <Slider label="Громкость, %" value={edit.volume} min={EDIT_LIMITS.volume[0]} max={EDIT_LIMITS.volume[1]} onChange={(volume) => set({ volume })} />}
        {source.hasAudio && <Slider label="Голос ниже / выше, полутона" value={edit.pitch} min={EDIT_LIMITS.pitch[0]} max={EDIT_LIMITS.pitch[1]} onChange={(pitch) => set({ pitch })} />}
        <Slider label="Затухание в конце, с" value={edit.fadeS} min={EDIT_LIMITS.fadeS[0]} max={EDIT_LIMITS.fadeS[1]} onChange={(fadeS) => set({ fadeS })} />

        <span className="foot-label">Субтитры</span>
        <div className="views">
          <button type="button" className={edit.subtitles ? 'chip is-on' : 'chip'} aria-pressed={edit.subtitles} disabled={!edit.subtitles && (!source.hasAudio || !data.canHear)} onClick={() => set({ subtitles: !edit.subtitles })}>
            по речи, на английском
          </button>
        </div>
        <p className="story-note">На видео всё выходит только на английском: заголовок, хук и субтитры. Что написано по-русски или сказано на другом языке, переводится при сборке; настройки остаются как есть. Превью показывает текст как он введён.</p>
        {!source.hasAudio && <p className="story-note">В ролике нет звука.</p>}
        {source.hasAudio && !data.canHear && <p className="story-note">Распознавание речи на сервере не установлено.</p>}

        <Logo edit={edit} set={set} logo={data.logo} onChange={onChange} />
      </div>

      <div className="post-actions">
        <button type="button" className="btn btn-solid" disabled={busy || v.work !== null || wrong !== null} onClick={() => void ask(() => askVideo(v.id, edit))}>
          {v.result ? 'Сделать заново' : 'Сделать'}
        </button>
        <button type="button" className="btn" onClick={() => set(PLAIN_EDIT)}>
          Сбросить
        </button>
        <span className="row-meta">выйдет {clockExact(Math.round(resultS * 10) / 10)}</span>
      </div>
      {(wrong ?? problem) && <p className="run-note is-error">{wrong ?? problem}</p>}
    </section>
  );
}

/** The parts cut from this video: each is a video of its own, and all of them come in one ZIP. */
function Parts({ v, parts: all }: { v: VideoItem; parts: VideoItem[] }) {
  const busy = all.filter((p) => p.work).length;
  const raw = all.filter((p) => p.work?.kind === 'make' || (p.edit && !p.result)).length;
  const short = (name: string) => (name.startsWith(`${v.name} · `) ? name.slice(v.name.length + 3) : name);
  return (
    <section className="block video-parts">
      <h3 className="block-title">Части · {all.length}</h3>
      <div className="post-buttons">
        <a className="btn btn-solid" href={partsZipUrl(v.id)} download>
          Скачать все одним ZIP
        </a>
        {busy > 0 && <span className="row-meta">ещё делаются: {busy}{raw > 0 ? ', в ZIP они попадут без обработки' : ''}</span>}
      </div>
      <ol>
        {[...all].reverse().map((p) => (
          <li key={p.id}>
            <button type="button" className="link-btn" onClick={() => go(['videos', p.id])}>
              {short(p.name)}
            </button>
            <span className="row-meta">{stateOf(p)}</span>
            {p.source && (
              <a className="link-btn" href={p.result ? `${videoUrl(p.id, 'result', p.result.name)}&download=1` : `${videoUrl(p.id, 'source')}&download=1`} download>
                MP4
              </a>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Cutting into parts: equal lengths or the operator's own times, each part as it is or made with a look. */
function Split({ v, source, data, edit, onChange }: { v: VideoItem; source: NonNullable<VideoItem['source']>; data: VideosResponse; edit: VideoEdit; onChange: () => void }) {
  const { busy, problem, ask } = useAsk(onChange);
  const [mode, setMode] = useKept('split-mode', 'every');
  const [every, setEvery] = useKept('split-every', '60');
  const [own, setOwn] = useState('');
  const [times, setTimes] = useTyped(`split-times:${v.id}`);
  const [look, setLook] = useState('none');
  const [face, setFace] = useKept('split-face', '');
  const [sure, setSure] = useState(false);
  const ownS = own.trim() ? parseEvery(own) : null;
  const stretches = mode === 'times' ? (times?.trim() ? parseStretches(times) : null) : splitEvery(source.durationS, ownS ?? Number(every));
  const got = stretches ? partsOf(stretches, source.durationS) : mode === 'times' && times?.trim() ? 'Таймкоды не читаются. Нужно так: 0:15-0:45, 1:00-1:12' : null;
  const looks: { id: string; name: string; look: EditLook | null }[] = [
    { id: 'none', name: 'без обработки', look: null },
    { id: 'edit', name: 'как в настройках выше', look: lookOf(edit) },
    ...VIDEO_PRESETS.map((p) => ({ id: `built:${p.name}`, name: p.name, look: lookOf(withPreset(PLAIN_EDIT, p.look)) })),
    ...data.presets.map((p) => ({ id: `saved:${p.id}`, name: p.name, look: p.look })),
  ];
  const chosen = looks.find((l) => l.id === look) ?? looks[0]!;
  const n = Array.isArray(got) ? got.length : 0;
  const cut = () => {
    if (!Array.isArray(got)) return;
    if (n > PARTS_ASK_OVER && !sure) return setSure(true);
    setSure(false);
    void ask(() => splitVideo(v.id, got, chosen.look, face === 'on' && data.canFace));
  };
  return (
    <section className="block video-split">
      <h3 className="block-title">Порезать на части</h3>
      <Choice
        value={mode as 'every' | 'times'}
        options={[
          { id: 'every', name: 'равными кусками' },
          { id: 'times', name: 'по таймкодам' },
        ]}
        onChange={(m) => { setMode(m); setSure(false); }}
      />
      {mode === 'every' ? (
        <>
          <div className="views">
            {SPLIT_EVERY_S.map((s) => (
              <button key={s} type="button" className={!ownS && Number(every) === s ? 'chip is-on' : 'chip'} aria-pressed={!ownS && Number(every) === s} onClick={() => { setEvery(String(s)); setOwn(''); setSure(false); }}>
                {s < 60 ? `${s} с` : `${s / 60} мин`}
              </button>
            ))}
          </div>
          <label className="video-own">
            Свой интервал
            <input placeholder="40, 1:30, 90с, 2 мин" aria-invalid={Boolean(own.trim()) && !ownS} value={own} onChange={(e) => { setOwn(e.target.value); setSure(false); }} />
          </label>
        </>
      ) : (
        <textarea className="video-title" rows={2} placeholder="0:15-0:45, 1:00-1:12 или по одному отрезку в строке" value={times ?? ''} onChange={(e) => { setTimes(e.target.value || null); setSure(false); }} />
      )}
      <span className="foot-label">Каждую часть</span>
      <Choice value={chosen.id} options={looks.map(({ id, name }) => ({ id, name }))} onChange={(id) => setLook(id)} />
      <div className="views">
        <button type="button" className={face === 'on' ? 'chip is-on' : 'chip'} aria-pressed={face === 'on'} disabled={!data.canFace} onClick={() => setFace(face === 'on' ? '' : 'on')}>
          Face Scan в каждой части: {face === 'on' ? 'да' : 'нет'}
        </button>
      </div>
      <p className="story-note">
        {face === 'on' ? 'Каждая часть сразу сделается с Face Scan на первые секунды; где лица нет, часть сделается без него.' : chosen.look ? 'Каждая часть сразу сделается с этой обработкой, по очереди.' : 'Части режутся точно по кадру, качество как у исходника.'} Каждая часть станет отдельным видео: его можно открыть, доработать и скачать, а все вместе одним ZIP.
      </p>
      <div className="post-actions">
        <button type="button" className={sure ? 'btn btn-solid is-warn' : 'btn btn-solid'} disabled={busy || v.work !== null || !Array.isArray(got) || (mode === 'every' && n < 2)} onClick={cut}>
          {sure ? `Выйдет ${parts(n)}. Точно резать?` : mode === 'every' && n === 1 ? 'Ролик короче куска: выберите меньше' : n > 0 ? `Порезать на ${parts(n)}` : 'Порезать'}
        </button>
        {Array.isArray(got) && n > 0 && <span className="row-meta">по {clock(Math.round(got[0]!.endS - got[0]!.startS))}{n > 1 && Math.abs(got.at(-1)!.endS - got.at(-1)!.startS - (got[0]!.endS - got[0]!.startS)) > 0.5 ? `, последняя ${clock(Math.round(got.at(-1)!.endS - got.at(-1)!.startS))}` : ''}</span>}
      </div>
      {typeof got === 'string' && <p className="run-note is-error">{got}</p>}
      {problem && <p className="run-note is-error">{problem}</p>}
    </section>
  );
}

/** BIO-SCAN HUD over chosen seconds: a new video; the seconds outside are copied from the file as they are. */
function BioScan({ v, source, data, onChange }: { v: VideoItem; source: NonNullable<VideoItem['source']>; data: VideosResponse; onChange: () => void }) {
  const { busy, problem, ask } = useAsk(onChange);
  const [times, setTimes] = useKept('bio-times', BIO_PRESETS[0]);
  const [which, setWhich] = useKept('bio-which', 'result');
  const [sfx, setSfx] = useKept('bio-sfx', 'on');
  const [zoom, setZoom] = useKept('bio-zoom', 'on');
  const [mode, setMode] = useKept('bio-mode', 'scan');
  const [kept, setKept] = useKept('bio-people', '');
  const game = mode === 'game';
  const people: BioPerson[] = (() => {
    try {
      const got = JSON.parse(kept) as BioPerson[];
      if (Array.isArray(got) && got.length) return got;
    } catch {
      // Not kept yet: a fresh set.
    }
    return bioPeople(1);
  })();
  const setPerson = (i: number, part: Partial<BioPerson>) => setKept(JSON.stringify(people.map((p, k) => (k === i ? { ...p, ...part } : p))));
  const wrong = game ? people.map((p) => bioPerson(p)).find((r) => typeof r === 'string') ?? null : null;
  const fromResult = which === 'result' && v.result !== null;
  const durationS = fromResult ? v.result!.durationS : source.durationS;
  const whole = `0:00-${clock(Math.floor(durationS))}`;
  const stretches = times.trim() ? parseStretches(times) : null;
  const got = stretches ? bioRanges(stretches, durationS) : times.trim() ? 'Таймкоды не читаются. Нужно так: 0:00-0:10, 0:45-0:55' : null;
  const go2 = () => {
    if (!stretches || typeof got === 'string' || !got) return;
    void ask(async () => {
      const made = await bioScanVideo(v.id, { which: fromResult ? 'result' : 'source', ranges: stretches, sfx: sfx === 'on', zoom: zoom === 'on', people: game ? people : [] });
      if (typeof made === 'string') return made;
      go(['videos', made.id]);
      return null;
    });
  };
  return (
    <section className="block video-split video-bio">
      <h3 className="block-title">BIO-SCAN HUD</h3>
      <p className="story-note">Рамки и сетка на лицах и людях, захват цели, карточки с живым портретом, наезд камеры и звуки сканера. Рисуется только на выбранных секундах, остальное копируется из файла без перекодирования, в исходном качестве.</p>
      {/* Hidden behind one button: opened, it shows the made-up profiles for game characters. */}
      <div className="views">
        <button type="button" className={game ? 'chip is-on' : 'quiet-btn'} aria-pressed={game} aria-expanded={game} onClick={() => setMode(game ? 'scan' : 'game')}>
          {game ? 'GAME-SCAN: включён' : 'GAME-SCAN'}
        </button>
      </div>
      {game && (
        <div className="bio-people">
          <p className="story-note">Для роликов из игр: каждому персонажу в кадре — выдуманные имя, возраст и Instagram, «IG PROFILE VERIFIED» и MATCH. Профили раздаются по порядку появления. Ники придуманы случайно и могут совпасть с чьим-то настоящим аккаунтом: проверьте или впишите свои.</p>
          {people.map((p, i) => (
            <div className="bio-person" key={i}>
              <span className="row-meta">{String(i + 1).padStart(2, '0')}</span>
              <input className="video-title" aria-label={`Имя ${i + 1}`} value={p.name} maxLength={22} onChange={(e) => setPerson(i, { name: e.target.value.toUpperCase() })} />
              <input className="video-title" aria-label={`Возраст ${i + 1}`} type="number" min={1} max={120} value={p.age} onChange={(e) => setPerson(i, { age: Number(e.target.value) })} />
              <input className="video-title" aria-label={`Instagram ${i + 1}`} value={`@${p.ig}`} maxLength={31} onChange={(e) => setPerson(i, { ig: e.target.value.replace(/^@/, '').toLowerCase() })} />
            </div>
          ))}
          <div className="views">
            <button type="button" className="chip" onClick={() => setKept(JSON.stringify(bioPeople(Math.floor(Math.random() * 2 ** 31))))}>
              Другие персонажи
            </button>
          </div>
        </div>
      )}
      <div className="views">
        {[...BIO_PRESETS, whole].map((p) => (
          <button key={p} type="button" className={times.trim() === p ? 'chip is-on' : 'chip'} aria-pressed={times.trim() === p} onClick={() => setTimes(p)}>
            {p === whole ? 'Весь ролик' : p}
          </button>
        ))}
      </div>
      <textarea className="video-title" rows={2} placeholder="0:00-0:10, 0:45-0:55 или по одному отрезку в строке" value={times} onChange={(e) => setTimes(e.target.value)} />
      {v.result && (
        <>
          <span className="foot-label">Поверх</span>
          <Choice value={fromResult ? 'result' : 'source'} options={[{ id: 'result', name: 'готового ролика' }, { id: 'source', name: 'исходника' }]} onChange={(w) => setWhich(w)} />
        </>
      )}
      <div className="views">
        <button type="button" className={sfx === 'on' ? 'chip is-on' : 'chip'} aria-pressed={sfx === 'on'} onClick={() => setSfx(sfx === 'on' ? '' : 'on')}>
          Звуки сканера: {sfx === 'on' ? 'да' : 'нет'}
        </button>
        <button type="button" className={zoom === 'on' ? 'chip is-on' : 'chip'} aria-pressed={zoom === 'on'} onClick={() => setZoom(zoom === 'on' ? '' : 'on')}>
          Наезд камеры: {zoom === 'on' ? 'да' : 'нет'}
        </button>
      </div>
      <div className="post-actions">
        <button type="button" className="btn btn-solid" disabled={busy || !data.canBioScan || !Array.isArray(got) || wrong !== null} onClick={go2}>
          {busy ? 'Ставлю в очередь…' : game ? 'Наложить GAME-SCAN' : 'Наложить BIO-SCAN'}
        </button>
        {Array.isArray(got) && <span className="row-meta">{bioRangesText(got)} · {clock(Math.round(got.reduce((s, r) => s + r.endS - r.startS, 0)))} со сканом</span>}
      </div>
      {!data.canBioScan && <p className="story-note">BIO-SCAN не установлен на сервере: нет Python с OpenCV или моделей.</p>}
      {wrong && <p className="run-note is-error">{wrong}</p>}
      {typeof got === 'string' && <p className="run-note is-error">{got}</p>}
      {problem && <p className="run-note is-error">{problem}</p>}
      <p className="story-note">Выйдет новое видео в списке, этот ролик не меняется. Подписи на английском.{game ? ' Профили выдуманы: режим для игровых персонажей, не для живых людей.' : ' В режиме «Скан» — только то, что измерено.'}</p>
    </section>
  );
}

interface PartProps {
  edit: VideoEdit;
  set: (part: Partial<VideoEdit>) => void;
  onChange: () => void;
}

const TONE_NAMES: Record<HookTone, string> = { cyan: 'голубой', amber: 'янтарный', red: 'красный', green: 'зелёный' };

/** The hook: asked for in words, thought up by the model, and then every word of it is the operator's to change. */
function HookPart({ v, edit, set, canHook, canFace, onChange, show }: PartProps & { v: VideoItem; canHook: boolean; canFace: boolean; show: (s: number) => void }) {
  const { busy, problem, ask } = useAsk(onChange);
  const [typed, setTyped] = useTyped(`hook:${v.id}`);
  const [taken, setTaken] = useTyped(`hook-taken:${v.id}`);
  // A Face Scan was asked for in no words: there is nothing to show as the wish.
  const wish = typed ?? (v.hook?.ask === 'Face Scan' ? '' : v.hook?.ask) ?? '';
  const hook = edit.hook;
  const [seconds, setSeconds] = useState(hook?.seconds ?? 5);
  const fresh = v.hook && v.hook.id !== taken ? v.hook : null;
  // Just thought up: it goes into the settings by itself, once. One taken off on purpose does not come back,
  // and in a new browser the settings of the last result hold.
  useEffect(() => {
    if (!fresh) return;
    setTaken(fresh.id);
    if (taken === null && v.edit) return;
    set({ hook: fresh.text });
    show(fresh.startS + Math.min(2, fresh.watchedS / 2));
  }, [fresh?.id]);
  const change = (part: Partial<HookText>) => hook && set({ hook: { ...hook, ...part } });

  return (
    <div className="video-hook">
      <span className="foot-label">ИИ-хук: первые секунды, от которых не пролистнут</span>
      <textarea className="video-title" rows={2} maxLength={HOOK_MAX.ask} placeholder="Какой хук нужен? Например: камера ловит водителя в рамку и читает, что он говорит" value={wish} onChange={(e) => setTyped(e.target.value)} />
      <div className="views">
        {HOOK_IDEAS.map((idea) => (
          <button key={idea} type="button" className={wish === idea ? 'chip is-on' : 'chip'} aria-pressed={wish === idea} title={idea} onClick={() => setTyped(idea)}>
            {idea.split(':')[0]}
          </button>
        ))}
      </div>
      <Slider label="Секунд" value={hook?.seconds ?? seconds} min={HOOK_SECONDS.min} max={Math.max(HOOK_SECONDS.min, Math.min(HOOK_SECONDS.max, Math.floor(((v.source?.durationS ?? HOOK_SECONDS.max) - edit.startS) * 100 / edit.speed)))} onChange={(s) => { setSeconds(s); change({ seconds: s }); }} />
      <div className="post-buttons">
        <button type="button" className={hook ? 'btn' : 'btn btn-solid'} disabled={busy || v.work !== null || !canHook || !wish.trim()} onClick={() => { setTaken(v.hook?.id ?? 'none'); void ask(() => askVideoHook(v.id, { ask: wish, startS: edit.startS, seconds: hook?.seconds ?? seconds, speed: edit.speed })); }}>
          {v.work?.kind === 'hook' ? 'Делается…' : hook ? 'Придумать заново' : 'Придумать хук'}
        </button>
        <button
          type="button"
          className="btn"
          title="Детектор находит лица в первых секундах: рамка, сетка лица, губы в такт звуку. Без ИИ и без лимита подписки."
          disabled={busy || v.work !== null || !canFace}
          onClick={() => { setTaken(v.hook?.id ?? 'none'); void ask(() => askVideoHook(v.id, { ask: 'Face Scan', face: true, startS: edit.startS, seconds: hook?.seconds ?? seconds, speed: edit.speed })); }}
        >
          Face Scan
        </button>
        {hook && (
          <button type="button" className="btn" onClick={() => set({ hook: null })}>
            Убрать хук
          </button>
        )}
        {!hook && v.hook && (
          <button type="button" className="btn" onClick={() => { set({ hook: v.hook!.text }); show(v.hook!.startS + 2); }}>
            Вернуть хук
          </button>
        )}
      </div>
      <p className="story-note">Face Scan: лицо находит детектор на сервере, хук строится сам, без ИИ. Тексты потом можно поменять.</p>
      {!canHook && <p className="story-note">Смотреть кадры некому: в настройке LLM_ORDER нет claude.</p>}
      {problem && <p className="run-note is-error">{problem}</p>}
      {hook && (
        <details className="video-hook-texts" open>
          <summary>Подписи хука</summary>
          <label>
            Прибор
            <input maxLength={HOOK_MAX.title} value={hook.title} onChange={(e) => change({ title: e.target.value })} />
          </label>
          <label>
            Панель
            <input maxLength={HOOK_MAX.badge} value={hook.badge} onChange={(e) => change({ badge: e.target.value })} />
          </label>
          <label>
            Внизу кадра
            <input maxLength={HOOK_MAX.status} value={hook.status} onChange={(e) => change({ status: e.target.value })} />
          </label>
          {hook.mode !== 'tracker' && (
            <label>
              {hook.mode === 'lips' ? 'Слова' : 'Мысль'}
              <textarea rows={2} maxLength={HOOK_MAX.words} value={hook.words} onChange={(e) => change({ words: e.target.value.replace(/\n/g, ' ') })} />
            </label>
          )}
          {hook.mode === 'lips' && <p className="story-note">Это слова, которые услышаны в ролике. Правьте только ошибки распознавания.</p>}
          {hook.mode === 'thoughts' && <p className="story-note">Над мыслью всегда стоит пометка «AI GUESS»: это догадка, а не слова человека.</p>}
          {hook.mode === 'tracker' &&
            hook.rows.map((row, i) => (
              <label key={i} className="video-hook-row">
                <input aria-label={`Строка ${i + 1}, название`} maxLength={HOOK_MAX.key} value={row.key} onChange={(e) => change({ rows: hook.rows.map((r, n) => (n === i ? { ...r, key: e.target.value } : r)) })} />
                <input aria-label={`Строка ${i + 1}, значение`} maxLength={HOOK_MAX.value} value={row.value} onChange={(e) => change({ rows: hook.rows.map((r, n) => (n === i ? { ...r, value: e.target.value } : r)) })} />
              </label>
            ))}
          {hook.tags.map((tag, i) => (
            <label key={i}>
              Метка {i + 1}
              <input maxLength={HOOK_MAX.tag} value={tag} onChange={(e) => change({ tags: hook.tags.map((t, n) => (n === i ? e.target.value : t)) })} />
            </label>
          ))}
          <Choice value={hook.tone} options={HOOK_TONES.map((id) => ({ id, name: TONE_NAMES[id] }))} onChange={(tone) => change({ tone })} />
        </details>
      )}
    </div>
  );
}

function Presets({ edit, set, data, onChange }: PartProps & { data: VideosResponse }) {
  const { busy, problem, ask } = useAsk(onChange);
  const [name, setName] = useState<string | null>(null);
  const now = JSON.stringify(edit);
  const isOn = (next: VideoEdit) => JSON.stringify(parseVideoEdit(next)) === now;
  const chosen = data.presets.find((p) => isOn({ ...edit, ...p.look }));
  return (
    <>
      <span className="foot-label">Пресет</span>
      <div className="views">
        {VIDEO_PRESETS.map((p) => {
          const next = withPreset(edit, p.look);
          return (
            <button key={p.name} type="button" className={isOn(next) ? 'chip is-on' : 'chip'} aria-pressed={isOn(next)} onClick={() => set(next)}>
              {p.name}
            </button>
          );
        })}
        {data.presets.map((p) => (
          <button key={p.id} type="button" className={p === chosen ? 'chip is-on' : 'chip'} aria-pressed={p === chosen} onClick={() => set({ ...p.look, ...(data.logo ? {} : { logo: 'none' }) })}>
            {p.name}
          </button>
        ))}
        {name === null && (
          <button type="button" className="chip" onClick={() => setName('')}>
            + сохранить свой
          </button>
        )}
      </div>
      {name !== null && (
        <form
          className="posted-form"
          onSubmit={(e) => {
            e.preventDefault();
            void ask(() => saveVideoPreset(name, lookOf(edit))).then((ok) => ok && setName(null));
          }}
        >
          <input autoFocus required maxLength={PRESET_NAME_MAX} placeholder="Название пресета" aria-label="Название пресета" value={name} onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="btn btn-solid" disabled={busy || !name.trim()}>
            Сохранить
          </button>
          <button type="button" className="btn" onClick={() => setName(null)}>
            Отмена
          </button>
          <p className="story-note">Сохранится всё, кроме отрезка и заголовка. Такое же название заменит прежний пресет.</p>
        </form>
      )}
      {chosen && (
        <button type="button" className="quiet-btn video-drop" disabled={busy} onClick={() => void ask(() => dropVideoPreset(chosen.id))}>
          Удалить пресет «{chosen.name}»
        </button>
      )}
      {problem && <p className="run-note is-error">{problem}</p>}
    </>
  );
}

function Logo({ edit, set, logo, onChange }: PartProps & { logo: string | null }) {
  const { busy, problem, ask } = useAsk(onChange);
  return (
    <>
      <span className="foot-label">Логотип</span>
      <Choice value={edit.logo} options={PLACES.map((p) => ({ ...p, off: p.id !== 'none' && !logo }))} onChange={(place) => set({ logo: place })} />
      <div className="styler-logo">
        {logo && <img src={logoUrl(logo)} alt="Логотип" />}
        <label className="btn file-btn" aria-disabled={busy}>
          {busy ? 'Загружаю…' : logo ? 'Заменить логотип' : 'Загрузить логотип'}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void ask(async () => (file.size > LOGO_MAX_BYTES ? 'Картинка больше 2 МБ.' : uploadLogo(file))).then((ok) => ok && edit.logo === 'none' && set({ logo: 'br' }));
            }}
          />
        </label>
      </div>
      <p className="story-note">{logo ? 'Логотип один на всю нишу, он же стоит на клипах.' : 'Лучше PNG с прозрачным фоном, до 2 МБ.'}</p>
      {edit.logo !== 'none' && <Slider label="Размер" value={edit.logoSize} min={LOGO_SIZE.min} max={LOGO_SIZE.max} onChange={(logoSize) => set({ logoSize })} />}
      {problem && <p className="run-note is-error">{problem}</p>}
    </>
  );
}

/** Beside a post with a video or a ready clip: takes the video and opens it in the tab. */
export function ToVideo({ from }: { from: { url: string } | { clipId: number } }) {
  const { busy, problem, ask } = useAsk(() => undefined);
  const take = () =>
    ask(async () => {
      const got = await ('url' in from ? addVideoLink(from.url) : addVideoClip(from.clipId));
      if (typeof got === 'string') return got;
      go(['videos', got.id]);
      return null;
    });
  return (
    <>
      <button type="button" className="btn" disabled={busy} onClick={() => void take()}>
        {'url' in from ? 'Скачать в уникализатор' : 'В уникализатор'}
      </button>
      {problem && <p className="run-note is-error">{problem}</p>}
    </>
  );
}

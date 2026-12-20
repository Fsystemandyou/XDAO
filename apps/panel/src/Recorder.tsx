import { clock, compactNumber, isOwnFile, timecodes, TRIM_MAX_S, TRIM_MIN_S, trimProblem, watchUrl, type ThreadCandidate } from '@xdao/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { addVideoFile, sendClipFile } from './api';
import { go } from './route';
import { useCopy } from './Threads';
import { VideoKey } from './VideoKey';
import { WatchVideos } from './Writing';

/**
 * A clip made in the operator's own browser: YouTube's ordinary player plays the stretch in front of him, and the
 * browser records that part of the page, after he has allowed it. No times are typed: he puts the player where the
 * stretch begins, presses "start", and presses "stop" where it ends. A moment the panel knows has a button of its own.
 * The recording goes the way of any own file: the server cuts, encodes and checks it.
 */

const YOUTUBE = 'https://www.youtube.com';
/** The player shows its title and buttons for a moment after it starts: it begins a little earlier, unrecorded. */
const RUN_UP_S = 4;
/** The player's word about where it is comes up to a quarter of a second late, and the first syllable must not be lost. */
const LEAD_S = 0.4;
/** The player says where it is a few times a second; waiting longer than this for a word from it means that it stands still. */
const STUCK_MS = 20_000;
/** Before the video starts there may be an advertisement, and the player tells nothing while it is shown. */
const BEFORE_MS = 120_000;

/** What the browser can do beyond the standard types. */
type CropTrack = MediaStreamTrack & { cropTo?: (target: unknown) => Promise<void> };
const cropTarget = () => (window as unknown as { CropTarget?: { fromElement: (el: Element) => Promise<unknown> } }).CropTarget;
export const canRecord = () => Boolean(navigator.mediaDevices?.getDisplayMedia) && typeof MediaRecorder !== 'undefined' && Boolean(cropTarget());

const FORMATS = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm'];

interface PlayerState {
  time: number;
  /** 1 = playing, 2 = paused, 3 = waiting for data. */
  state: number;
  duration: number | null;
  title: string | null;
}

/** YouTube's player, spoken to by messages: the page loads no script of YouTube. */
function usePlayer() {
  const frame = useRef<HTMLIFrameElement>(null);
  const now = useRef<PlayerState>({ time: 0, state: -1, duration: null, title: null });
  const [shown, setShown] = useState<PlayerState>(now.current);
  const [broken, setBroken] = useState(false);
  const say = useCallback((message: object) => frame.current?.contentWindow?.postMessage(JSON.stringify(message), YOUTUBE), []);
  const command = useCallback((func: string, args: unknown[] = []) => say({ event: 'command', func, args }), [say]);

  useEffect(() => {
    let heard = false;
    const listen = (e: MessageEvent) => {
      if (e.origin !== YOUTUBE || e.source !== frame.current?.contentWindow || typeof e.data !== 'string') return;
      let m: { event?: string; info?: unknown };
      try {
        m = JSON.parse(e.data) as typeof m;
      } catch {
        return;
      }
      heard = true;
      if (m.event === 'onError') setBroken(true);
      if (typeof m.info !== 'object' || m.info === null) return;
      const i = m.info as { currentTime?: unknown; playerState?: unknown; duration?: unknown; videoData?: { title?: unknown } };
      const was = now.current;
      now.current = {
        time: typeof i.currentTime === 'number' ? i.currentTime : was.time,
        state: typeof i.playerState === 'number' ? i.playerState : was.state,
        duration: typeof i.duration === 'number' && i.duration > 0 ? i.duration : was.duration,
        title: typeof i.videoData?.title === 'string' && i.videoData.title ? i.videoData.title : was.title,
      };
      setShown(now.current);
    };
    window.addEventListener('message', listen);
    // The player answers nobody who has not asked, and it is not known when it is ready to be asked.
    const hello = setInterval(() => {
      if (heard) return clearInterval(hello);
      say({ event: 'listening', id: 'xdao', channel: 'widget' });
    }, 400);
    return () => {
      window.removeEventListener('message', listen);
      clearInterval(hello);
    };
  }, [say]);
  return { frame, now, shown, broken, command };
}

class Said extends Error {}

const refusal = (err: unknown): string => {
  if (err instanceof Said) return err.message;
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError') return 'Браузер не получил разрешения на запись. Нажмите кнопку записи ещё раз и разрешите запись этой вкладки.';
  return 'Записать не удалось. Попробуйте ещё раз.';
};

/** The stretch marked in a video by two buttons, or the one the panel found. */
interface Marks {
  from: number | null;
  to: number | null;
}

/** A file on the operator's disk, or the stretch opened in the tab "Видео" to be edited. */
type Goal = 'file' | 'edit';

interface Props {
  c: ThreadCandidate;
  youtubeId: string;
  title: string | null;
  from?: number | null;
  to?: number | null;
  /** What the stretch is wanted for: done by itself as soon as it is recorded. Without it the operator chooses then. */
  goal?: Goal;
  /** The marks outlive the window: the list under the hero copies them too. */
  onMarks?: (marks: Marks) => void;
  onClose: () => void;
  onChange: () => void;
}

export function Recorder({ c, youtubeId, title, from = null, to = null, goal, onMarks, onClose, onChange }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const { frame, now, shown, broken, command } = usePlayer();
  const [step, setStep] = useState<'choose' | 'recording' | 'made' | 'sending'>('choose');
  /** Where the stretch begins, and where it ends by itself: at the known end, or at the longest X takes. */
  const [taken, setTaken] = useState<{ start: number; end: number; known: boolean } | null>(null);
  /** The recording itself goes on; until then the operator may touch the player, to skip an advertisement. */
  const [rolling, setRolling] = useState(false);
  const [made, setMade] = useState<{ file: File; url: string; stalled: boolean; silent: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Per cent of the recording already sent to be edited. */
  const [share, setShare] = useState<number | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const finish = useRef<(() => void) | null>(null);

  useEffect(() => {
    dialog.current?.showModal();
    return () => cancel.current?.();
  }, []);
  useEffect(() => () => void (made && URL.revokeObjectURL(made.url)), [made]);

  const record = async (start: number, knownEnd: number | null) => {
    const { duration } = now.current;
    const end = Math.min(knownEnd ?? Infinity, start + TRIM_MAX_S, duration ?? Infinity);
    if (end - start < TRIM_MIN_S) return setProblem('Плеер стоит в самом конце ролика. Перемотайте его к началу нужного места.');
    setTaken({ start, end, known: knownEnd !== null });
    setProblem(null);
    setMade(null);
    let stream: MediaStream | null = null;
    let ears: AudioContext | null = null;
    let stop = false;
    let enough = false;
    cancel.current = () => (stop = true);
    finish.current = () => (enough = true);
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 30 },
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        preferCurrentTab: true,
        selfBrowserSurface: 'include',
      } as DisplayMediaStreamOptions);
      const track = stream.getVideoTracks()[0] as CropTrack | undefined;
      if (stream.getAudioTracks().length === 0) throw new Said('Запись пошла бы без звука. Нажмите ещё раз и включите в окне браузера звук вкладки.');
      try {
        await track!.cropTo!(await cropTarget()!.fromElement(box.current!));
      } catch {
        throw new Said('Выбрана другая вкладка. Нажмите ещё раз и выберите эту, с панелью.');
      }
      track!.addEventListener('ended', () => (stop = true));
      setRolling(false);
      setStep('recording');

      const mimeType = FORMATS.find((f) => MediaRecorder.isTypeSupported(f));
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 160_000 });
      const parts: Blob[] = [];
      recorder.ondataavailable = (e) => e.data.size > 0 && parts.push(e.data);
      const finished = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));

      // A recording without a sound is known only when it is too late: the tab muted, or the sound not shared.
      ears = new AudioContext();
      const ear = ears.createAnalyser();
      ears.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(ear);
      const heard = new Float32Array(ear.fftSize);
      let loudest = 0;

      command('unMute');
      command('setVolume', [100]);
      command('seekTo', [Math.max(0, start - RUN_UP_S), true]);
      command('playVideo');
      const began = performance.now();
      let moved = { time: -1, at: began };
      let stalled = false;
      // The old place is still reported for a moment after the jump.
      let arrived = false;
      while (!stop) {
        await new Promise((r) => setTimeout(r, 40));
        const { time, state } = now.current;
        if (time !== moved.time) moved = { time, at: performance.now() };
        if (performance.now() - moved.at > (arrived ? STUCK_MS : BEFORE_MS)) throw new Said('Ролик не играет. Запустите его в плеере сами и попробуйте ещё раз.');
        if (!arrived) arrived = state === 1 && time >= start - RUN_UP_S - 1 && time < end;
        if (!arrived) continue;
        if (recorder.state === 'inactive') {
          if (time >= start - LEAD_S) {
            recorder.start(1000);
            setRolling(true);
          }
        } else {
          if (state === 3) stalled = true;
          ear.getFloatTimeDomainData(heard);
          for (const v of heard) loudest = Math.max(loudest, Math.abs(v));
          if (enough) break;
          if (state === 2 || state === 0) {
            // Without a known end a stopped player is the operator's word that this is enough.
            if (time < end - 1 && (knownEnd !== null || time - start < TRIM_MIN_S)) throw new Said('Ролик остановился, запись прервана. Попробуйте ещё раз.');
            break;
          }
          if (time >= end) break;
        }
      }
      if (recorder.state !== 'inactive') {
        recorder.stop();
        await finished;
      }
      command('pauseVideo');
      if (stop) {
        setStep('choose');
        return;
      }
      const type = (mimeType ?? 'video/webm').split(';')[0]!;
      const file = new File(parts, `youtube-${youtubeId}-${Math.round(start)}.${type.endsWith('mp4') ? 'mp4' : 'webm'}`, { type });
      if (file.size === 0) throw new Said('Запись вышла пустой. Попробуйте ещё раз.');
      const url = URL.createObjectURL(file);
      const silent = loudest < 0.004;
      setMade({ file, url, stalled, silent });
      setStep('made');
      // A recording with something wrong in it is looked at first.
      if (silent || stalled || !goal) return;
      if (goal === 'edit') return void (await edit(file));
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      link.click();
    } catch (err) {
      command('pauseVideo');
      setProblem(refusal(err));
      setStep('choose');
    } finally {
      stream?.getTracks().forEach((t) => t.stop());
      void ears?.close();
      cancel.current = null;
      finish.current = null;
    }
  };

  const send = async () => {
    if (!made || !taken) return;
    setStep('sending');
    setProblem(null);
    const refused = await sendClipFile(c.id, made.file, null, { youtubeId, startS: taken.start }).catch(() => 'Сервер панели не отвечает. Запись цела, попробуйте ещё раз.');
    onChange();
    if (refused === null) return dialog.current?.close();
    setProblem(refused);
    setStep('made');
  };

  /** The recording is opened in the tab "Видео" to be edited; the hero's clip stays as it was. */
  const edit = async (file: File) => {
    setStep('sending');
    setProblem(null);
    const got = await addVideoFile(file, setShare).catch(() => 'Сервер панели не отвечает. Запись цела, попробуйте ещё раз.');
    setShare(null);
    if (typeof got === 'string') {
      setProblem(got);
      return setStep('made');
    }
    dialog.current?.close();
    go(['videos', got.id]);
  };

  const here = () => Math.round(now.current.time * 10) / 10;
  const [marks, setMarks] = useState<Marks>({ from, to });
  const mark = (next: Marks) => {
    setMarks(next);
    onMarks?.(next);
  };
  // An end before the beginning belongs to another place: it goes.
  const markStart = () => mark({ from: here(), to: marks.to !== null && marks.to > here() ? marks.to : null });
  const markEnd = () => mark({ from: marks.from !== null && marks.from < here() ? marks.from : null, to: here() });
  const found = marks.from !== null && marks.from === from && marks.to === to;
  const wrong = marks.from !== null && marks.to !== null ? trimProblem(marks.from, marks.to) : null;
  const moment = marks.from !== null && marks.to !== null && !wrong ? { from: marks.from, to: marks.to } : null;
  const off = broken || !canRecord() || step === 'sending';
  const recorded = taken ? Math.max(0, Math.floor(shown.time - taken.start)) : 0;
  const src = `${YOUTUBE}/embed/${youtubeId}?${new URLSearchParams({ enablejsapi: '1', origin: window.location.origin, rel: '0', playsinline: '1', start: String(Math.floor(from ?? 0)) })}`;
  const recording = step === 'recording';

  return (
    <dialog ref={dialog} className="window recorder" aria-label={`Клип из ролика: ${c.name}`} onClose={onClose}>
      <div className="window-body">
        <header className="window-head">
          <span>{c.name} · {title ?? shown.title ?? 'ролик YouTube'}</span>
          <button type="button" className="btn" aria-label="Закрыть" onClick={() => dialog.current?.close()}>
            ×
          </button>
        </header>
        {/* Nothing may lie over the player while it is recorded, and the mouse must not wake its buttons. */}
        <div ref={box} className={recording && rolling ? 'recorder-player is-recording' : 'recorder-player'}>
          <iframe ref={frame} src={src} title="Ролик YouTube" referrerPolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media" />
        </div>
        {broken && <p className="run-note is-error">Этот ролик не играет на других сайтах. Откройте его на YouTube или возьмите другой.</p>}
        {recording ? (
          <div className="post-actions" role="status">
            <span className="fact fact-warn">
              {!rolling ? 'сейчас начнётся…' : `идёт запись: ${recorded} ${taken!.known ? `из ${Math.round(taken!.end - taken!.start)} с` : 'с'}`}
            </span>
            <button type="button" className="btn btn-solid" disabled={!rolling || recorded < TRIM_MIN_S} onClick={() => finish.current?.()}>
              Стоп
            </button>
            <button type="button" className="btn" onClick={() => cancel.current?.()}>
              Отменить
            </button>
            <span className="story-note">{rolling ? `${taken!.known ? 'Остановится сама в конце места.' : `Нажмите «Стоп», когда хватит. Через ${Math.round(taken!.end - taken!.start)} с остановится сама.`} Не уходите с этой вкладки.` : 'Если идёт реклама, пропустите её или дождитесь конца. Если плеер стоит, нажмите в нём «играть».'}</span>
          </div>
        ) : (
          <>
          <div className="recorder-row">
            <button type="button" className="btn" disabled={broken} onClick={markStart}>
              Начало здесь
            </button>
            <button type="button" className="btn" disabled={broken} onClick={markEnd}>
              Конец здесь
            </button>
            <span className="recorder-marks" role="status">
              {marks.from === null && marks.to === null ? 'не отмечено' : marks.from !== null && marks.to !== null ? <b className="take-this">{timecodes(marks.from, marks.to)}</b> : `${marks.from === null ? '…' : clock(marks.from)}-${marks.to === null ? '…' : clock(Math.ceil(marks.to))}`}
              {moment && ` · ${Math.round(moment.to - moment.from)} с`}
            </span>
            <LinkAndTimes youtubeId={youtubeId} {...marks} />
          </div>
          {wrong && <p className="story-note">{wrong} Скопировать таймкоды всё равно можно.</p>}
          <div className="recorder-row">
            {moment && (
              <button type="button" className={made ? 'btn' : 'btn btn-solid'} disabled={off} onClick={() => void record(moment.from, moment.to)}>
                {found ? 'Записать найденное место' : 'Записать отмеченное'}, {Math.round(moment.to - moment.from)} с
              </button>
            )}
            {made && taken && !taken.known && (
              <button type="button" className="btn" disabled={off} onClick={() => void record(taken.start, null)}>
                Записать заново с того же места
              </button>
            )}
            <button type="button" className={made || moment ? 'btn' : 'btn btn-solid'} disabled={off} onClick={() => void record(here(), null)}>
              Начать запись с {clock(shown.time)}
            </button>
          </div>
          </>
        )}
        {!canRecord() && <p className="run-note is-error">Запись работает в Chrome или Edge на компьютере, когда панель открыта по https.</p>}
        {problem && <p className="run-note is-error" role="alert">{problem}</p>}
        {step === 'choose' && !problem && canRecord() && (
          <p className="story-note">YouTube не отдаёт файл серверу, поэтому отрезок записывает ваш браузер, пока ролик играет. {moment ? 'Нажмите «Записать» выше и разрешите запись этой вкладки со звуком.' : 'Найдите в плеере нужное место и нажмите «Начать запись», а когда хватит, «Стоп».'} {goal === 'edit' ? 'Потом отрезок сам откроется в уникализаторе.' : goal === 'file' ? 'Потом файл скачается сам.' : 'Потом выберете: к посту, файлом или в уникализатор.'} Режете ботом: отметьте «Начало здесь» и «Конец здесь», потом в боте «✂️ Порезать», ссылка и следующим сообщением таймкоды. Браузер попросит разрешить запись этой вкладки со звуком. Ролик сам отмотается на несколько секунд назад, чтобы не потерять начало. Если идёт реклама, дайте ей закончиться.</p>
        )}
        {made && !recording && (
          <div className="recorder-made">
            <video src={made.url} controls />
            {made.silent && <p className="run-note is-error">В записи тишина, клипом к посту панель такой не возьмёт. Включите звук в плеере и у вкладки, в окне разрешения отметьте «звук вкладки» и запишите заново.</p>}
            {made.stalled && <p className="run-note is-error">Во время записи ролик подгружался, в клипе может быть пауза. Посмотрите его перед отправкой.</p>}
            <div className="post-actions">
              <a className={goal === 'file' ? 'btn btn-solid' : 'btn'} href={made.url} download={made.file.name}>
                Скачать отрезок
              </a>
              <button type="button" className={goal === 'edit' ? 'btn btn-solid' : 'btn'} disabled={step === 'sending'} onClick={() => void edit(made.file)}>
                {share !== null ? `Отправляется: ${share}%` : 'В уникализатор'}
              </button>
              <button type="button" className={goal ? 'btn' : 'btn btn-solid'} disabled={step === 'sending'} title="Клип встанет рядом с текстом поста, без монтажа" onClick={() => void send()}>
                {step === 'sending' && share === null ? 'Отдаю панели…' : 'Взять клипом к посту'}
              </button>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}

/** Puts exactly this text in the clipboard, with not a word around it: it goes into another program. */
function Copy({ text, label }: { text: string; label: string }) {
  const { copied, copy } = useCopy(text);
  return (
    <button type="button" className="btn" onClick={() => copy(text)}>
      {copied === 'yes' ? 'Скопировано' : copied === 'failed' ? 'Не скопировалось, выделите сами' : label}
    </button>
  );
}

/** The bot that cuts videos asks for the link first and for the times in the next message, so there are two buttons, in that order. */
function LinkAndTimes({ youtubeId, from, to }: Marks & { youtubeId: string }) {
  const times = from !== null && to !== null ? timecodes(from, to) : null;
  return (
    <>
      <Copy text={watchUrl(youtubeId)} label="Скопировать ссылку" />
      {times && <Copy text={times} label={`Скопировать ${times}`} />}
    </>
  );
}

/** A video this short is a ready clip: it is taken whole while nobody has named the stretch in it. */
const WHOLE_S = 60;
const whole = (v: ThreadCandidate['videos'][number]) => !v.moment && !v.unfit && v.durationS !== null && v.durationS >= 4 && v.durationS <= WHOLE_S;

/** The videos found for the hero: what to open, where in it, and a way to take the stretch here. */
export function Videos({ c, onChange, onOpen }: { c: ThreadCandidate; onChange: () => void; /** The recorder has been opened or closed: whoever shows the hero must not take him away meanwhile. */ onOpen?: (open: boolean) => void }) {
  const [open, setOpen] = useState<{ youtubeId: string; title: string | null; from: number | null; to: number | null; goal: Goal } | null>(null);
  const [marked, setMarked] = useState<Record<string, Marks>>({});
  // The moment is known and only its file is missing: that one comes first, with its edges.
  const moment = c.clip && c.clip.file.state !== 'ready' && !isOwnFile(c.clip.youtubeId) ? c.clip : null;
  const rows = [
    ...(moment ? [{ youtubeId: moment.youtubeId, title: moment.title, channel: moment.channel, durationS: null, views: null, why: null, moment: null, unfit: null, from: moment.startS, to: moment.endS, isWhole: false }] : []),
    // With a ready clip of the panel's own nobody needs other videos under it; under a recording they say where it came from.
    ...(c.clip?.file.state === 'ready' && !isOwnFile(c.clip.youtubeId) ? [] : c.videos.filter((v) => v.youtubeId !== moment?.youtubeId).map((v) => ({ ...v, from: v.moment?.startS ?? (whole(v) ? 0 : null), to: v.moment?.endS ?? (whole(v) ? v.durationS : null), isWhole: whole(v) }))),
  ];
  useEffect(() => onOpen?.(open !== null), [open, onOpen]);
  // With the recorder open everything stays: a clip that came meanwhile must not throw the recording away.
  if (rows.length === 0 && !open) return null;
  return (
    <div className="videos">
      <span className="foot-label">Ролики для клипа: {rows.length}</span>
      {c.recordOnly && !c.canWatch && <VideoKey onChange={onChange} />}
      {c.clip?.file.state !== 'ready' && <WatchVideos c={c} onChange={onChange} />}
      <ul>
        {rows.map((v) => {
          const { from, to } = marked[v.youtubeId] ?? v;
          return (
          <li key={v.youtubeId}>
            <a href={watchUrl(v.youtubeId, from ?? undefined)} target="_blank" rel="noreferrer">
              {v.title ?? watchUrl(v.youtubeId)}
            </a>
            <p className="row-meta">
              {[v.channel, v.durationS === null ? null : `длина ${clock(v.durationS)}`, v.views === null ? null : `${compactNumber(v.views)} просмотров`].filter(Boolean).join(' · ')}
            </p>
            <p className="row-meta">
              {from !== null && to !== null ? (
                <>
                  Скачать: <b className="take-this">{timecodes(from, to)}</b> · {Math.round(to - from)} с{v.isWhole && !marked[v.youtubeId] && ', весь ролик'}
                </>
              ) : v.unfit ? (
                `просмотрен, отрезка нет: ${v.unfit}`
              ) : (
                c.watching ? 'ИИ ищет отрезок' : 'отрезок ещё не найден'
              )}
            </p>
            {v.moment?.reason && <p className="story-note">{v.moment.reason}{v.moment.quote && ` «${v.moment.quote}»`}</p>}
            {(from === null || to === null) && !v.unfit && v.why && <p className="story-note">{v.why}</p>}
            <div className="post-actions">
              <button type="button" className="btn btn-solid" onClick={() => setOpen({ ...v, from, to, goal: 'file' })}>
                Скачать отрезок
              </button>
              <button type="button" className="btn btn-solid" onClick={() => setOpen({ ...v, from, to, goal: 'edit' })}>
                В уникализатор
              </button>
              <LinkAndTimes youtubeId={v.youtubeId} from={from} to={to} />
            </div>
          </li>
          );
        })}
      </ul>
      {open && <Recorder c={c} youtubeId={open.youtubeId} title={open.title} from={open.from} to={open.to} goal={open.goal} onMarks={(m) => setMarked((was) => ({ ...was, [open.youtubeId]: m }))} onClose={() => setOpen(null)} onChange={onChange} />}
    </div>
  );
}

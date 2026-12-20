/** The tab "Видео": a video by a link to a post or from the computer, the operator's settings, a real frame with them, and the finished MP4. */
import {
  clock, clockExact, EDIT_LIMITS, editLength, editProblem, HOOK_IDEAS, HOOK_MAX, HOOK_SECONDS, HOOK_TONES, hookProblem, LOGO_MAX_BYTES, LOGO_SIZE, lookOf, parseVideoEdit, PLAIN_EDIT, PRESET_NAME_MAX, TITLE_MAX, VIDEO_PRESETS, VIDEO_STEPS, withPreset,
  type HookText, type HookTone, type VideoEdit, type VideoItem, type VideosResponse,
} from '@xdao/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { addVideoFile, addVideoLink, askVideo, askVideoHook, cancelVideo, dropVideoPreset, fetchVideos, logoUrl, removeVideo, saveVideoPreset, uploadLogo, videoPreviewUrl, videoUrl } from './api';
import { PLACES, Slider, useSettled } from './ClipStyler';
import { useTyped } from './kept';
import { go, idOf, leave, type Route } from './route';
import { FAILED, useAsk, useNewest, useRefresh } from './Writing';

const megabytes = (bytes: number) => `${(bytes / 1_048_576).toFixed(1).replace('.', ',')} МБ`;
const message = (err: unknown) => (err instanceof Error ? err.message : FAILED);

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
  return (
    <main className="page">
      <div className="title-row">
        <h1>Видео</h1>
        <p className="title-count">Ссылка на пост или файл → настройки → готовый MP4. Хранится месяц.</p>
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
          <Add onAdded={load} />
          {data?.videos.length === 0 && <p className="empty">Пока пусто. Вставьте ссылку на пост с видео или загрузите файл.</p>}
          {data && data.videos.length > 0 && (
            <ul className="video-list">
              {data.videos.map((v) => (
                <li key={v.id}>
                  <button type="button" className="video-tile" onClick={() => go(['videos', v.id])}>
                    <span className="video-still">
                      {v.source && <img src={videoUrl(v.id, 'poster')} alt="" loading="lazy" />}
                      {v.source && <span className="clip-length">{clock(Math.max(1, Math.round(v.source.durationS)))}</span>}
                    </span>
                    <b>{v.name}</b>
                    <span className="row-meta">{stateOf(v)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </main>
  );
}

function stateOf(v: VideoItem): string {
  if (v.work) return !v.work.running ? 'в очереди' : `${{ fetch: 'загружается', hook: 'ИИ придумывает хук', make: 'делается' }[v.work.kind]}${v.work.percent === null ? '' : `, ${v.work.percent}%`}`;
  if (v.result) return `готово, ${megabytes(v.result.bytes)}`;
  return v.error ? 'не вышло' : 'ждёт настроек';
}

function Add({ onAdded }: { onAdded: () => void }) {
  const [url, setUrl] = useTyped('video-link');
  const [share, setShare] = useState<number | null>(null);
  const { busy, problem, ask } = useAsk(onAdded);
  const open = (send: () => Promise<{ id: number } | string>) =>
    ask(async () => {
      const got = await send();
      if (typeof got === 'string') return got;
      go(['videos', got.id]);
      return null;
    });
  return (
    <section className="block">
      <form
        className="posted-form"
        onSubmit={(e) => {
          e.preventDefault();
          void open(async () => {
            const got = await addVideoLink(url ?? '');
            if (typeof got !== 'string') setUrl(null);
            return got;
          });
        }}
      >
        <input type="url" required placeholder="https://x.com/имя/status/…" aria-label="Ссылка на пост в X" value={url ?? ''} onChange={(e) => setUrl(e.target.value || null)} />
        <button type="submit" className="btn btn-solid" disabled={busy || !url?.trim()}>
          Забрать видео
        </button>
        <label className="btn file-btn" aria-disabled={busy}>
          {share === null ? 'Загрузить файл' : share < 100 ? `Загружаю… ${share}%` : 'Проверяю файл…'}
          <input
            type="file"
            accept="video/*,.mkv,.avi,.mov"
            disabled={busy}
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
      {problem && <p className="run-note is-error">{problem}</p>}
    </section>
  );
}

function Working({ v, work, onChange }: { v: VideoItem; work: NonNullable<VideoItem['work']>; onChange: () => void }) {
  const { busy, problem, ask } = useAsk(onChange);
  const steps = VIDEO_STEPS[work.kind];
  // Without subtitles there is nothing to listen to: one step, not two.
  const shown = work.kind === 'make' && !v.edit?.subtitles ? steps.slice(-1) : [...steps];
  const step = Math.max(0, work.step - (steps.length - shown.length));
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
            Открыть пост
          </a>
        )}
        <button type="button" className="quiet-btn" disabled={busy} onBlur={() => setSure(false)} onClick={() => (sure ? void ask(() => removeVideo(v.id)).then((ok) => ok && go(['videos'], { replace: true })) : setSure(true))}>
          {sure ? 'Точно убрать видео и результат?' : 'Убрать'}
        </button>
      </div>
      {problem && <p className="run-note is-error">{problem}</p>}
      {v.work && <Working v={v} work={v.work} onChange={onChange} />}
      {v.error && <p className={v.result || v.source ? 'run-note is-warn' : 'run-note is-error'}>{v.error}</p>}
      {v.result && !v.work && (
        <section className="block video-result">
          <h3 className="block-title">Готовый ролик</h3>
          <video key={v.result.name} src={videoUrl(v.id, 'result', v.result.name)} controls playsInline preload="metadata" />
          <div className="post-buttons">
            <a className="btn btn-solid" href={`${videoUrl(v.id, 'result', v.result.name)}&download=1`} download>
              Скачать MP4
            </a>
            <span className="row-meta">
              {v.result.width}×{v.result.height}, {clockExact(Math.round(v.result.durationS * 10) / 10)}, {megabytes(v.result.bytes)}
            </span>
          </div>
        </section>
      )}
      {v.source && <Editor v={v} source={v.source} data={data} onChange={onChange} />}
    </>
  );
}

/** Settings being chosen outlive a reload; a spoiled record of them is not taken. */
function useEdit(v: VideoItem): [VideoEdit, (part: Partial<VideoEdit>) => void] {
  const [typed, setTyped] = useTyped(`video:${v.id}`);
  let edit = v.edit ?? PLAIN_EDIT;
  try {
    edit = (typed && parseVideoEdit(JSON.parse(typed))) || edit;
  } catch {
    // The settings of the last result stay.
  }
  return [edit, (part) => setTyped(JSON.stringify({ ...edit, ...part }))];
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

const FRAMES: { id: VideoEdit['frame']; name: string }[] = [
  { id: 'source', name: 'как в ролике' },
  { id: 'vertical', name: 'вертикальный 9:16' },
  { id: 'square', name: 'квадрат 1:1' },
];

function Editor({ v, source, data, onChange }: { v: VideoItem; source: NonNullable<VideoItem['source']>; data: VideosResponse; onChange: () => void }) {
  const [edit, set] = useEdit(v);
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
        <div className="views">
          <button type="button" className={edit.startS > 0 ? 'chip is-on' : 'chip'} onClick={() => { const startS = moment(); set({ startS, ...(edit.endS !== null && edit.endS <= startS ? { endS: null } : {}) }); }}>
            начало здесь{edit.startS > 0 ? `: ${clockExact(edit.startS)}` : ''}
          </button>
          <button type="button" className={edit.endS === null ? 'chip' : 'chip is-on'} onClick={() => { const endS = moment(); if (endS > 0) set({ endS, ...(edit.startS >= endS ? { startS: 0 } : {}) }); }}>
            конец здесь{edit.endS === null ? '' : `: ${clockExact(edit.endS)}`}
          </button>
          {(edit.startS > 0 || edit.endS !== null) && (
            <button type="button" className="chip" onClick={() => set({ startS: 0, endS: null })}>
              весь ролик
            </button>
          )}
        </div>
      </div>

      <div className="styler-controls">
        <HookPart v={v} edit={edit} set={set} canHook={data.canHook} onChange={onChange} show={look} />
        <Presets edit={edit} set={set} data={data} onChange={onChange} />

        <span className="foot-label">Кадр</span>
        <Choice value={edit.frame} options={FRAMES} onChange={(f) => set({ frame: f, shift: 50 })} />
        {narrower && <Slider label={lying ? 'Левее / правее' : 'Выше / ниже'} value={edit.shift} min={0} max={100} onChange={(shift) => set({ shift })} />}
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

        <span className="foot-label">Субтитры</span>
        <div className="views">
          <button type="button" className={edit.subtitles ? 'chip is-on' : 'chip'} aria-pressed={edit.subtitles} disabled={!edit.subtitles && (!source.hasAudio || !data.canHear)} onClick={() => set({ subtitles: !edit.subtitles })}>
            по речи, на языке ролика
          </button>
        </div>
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

interface PartProps {
  edit: VideoEdit;
  set: (part: Partial<VideoEdit>) => void;
  onChange: () => void;
}

const TONE_NAMES: Record<HookTone, string> = { cyan: 'голубой', amber: 'янтарный', red: 'красный', green: 'зелёный' };

/** The hook: asked for in words, thought up by the model, and then every word of it is the operator's to change. */
function HookPart({ v, edit, set, canHook, onChange, show }: PartProps & { v: VideoItem; canHook: boolean; show: (s: number) => void }) {
  const { busy, problem, ask } = useAsk(onChange);
  const [typed, setTyped] = useTyped(`hook:${v.id}`);
  const [taken, setTaken] = useTyped(`hook-taken:${v.id}`);
  const wish = typed ?? v.hook?.ask ?? '';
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
      <Slider label="Секунд" value={hook?.seconds ?? seconds} min={HOOK_SECONDS.min} max={HOOK_SECONDS.max} onChange={(s) => { setSeconds(s); change({ seconds: s }); }} />
      <div className="post-buttons">
        <button type="button" className={hook ? 'btn' : 'btn btn-solid'} disabled={busy || v.work !== null || !canHook || !wish.trim()} onClick={() => { setTaken(v.hook?.id ?? 'none'); void ask(() => askVideoHook(v.id, { ask: wish, startS: edit.startS, seconds: hook?.seconds ?? seconds, speed: edit.speed })); }}>
          {v.work?.kind === 'hook' ? 'ИИ думает…' : hook ? 'Придумать заново' : 'Придумать хук'}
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

/** Beside a post with a video: takes the video and opens it in the tab. */
export function ToVideo({ url }: { url: string }) {
  const { busy, problem, ask } = useAsk(() => undefined);
  const take = () =>
    ask(async () => {
      const got = await addVideoLink(url);
      if (typeof got === 'string') return got;
      go(['videos', got.id]);
      return null;
    });
  return (
    <>
      <button type="button" className="btn" disabled={busy} onClick={() => void take()}>
        В видео
      </button>
      {problem && <p className="run-note is-error">{problem}</p>}
    </>
  );
}

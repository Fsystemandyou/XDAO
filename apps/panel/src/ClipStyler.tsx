/** Dressing the clip: an upright frame, the logo, colours. What is shown is a real frame made by the same filters as the file. */
import { COLOUR_LIMIT, isPlain, LOGO_MAX_BYTES, LOGO_SIZE, PLAIN_STYLE, type ClipStyle, type LogoPlace, type ThreadCandidate } from '@xdao/shared';
import { useEffect, useRef, useState } from 'react';
import { askStyle, fetchClipStyle, logoUrl, previewUrl, uploadLogo } from './api';
import { FAILED, isOpen, Progress, useAsk } from './Writing';

export const PLACES: { id: LogoPlace; name: string }[] = [
  { id: 'none', name: 'нет' },
  { id: 'tl', name: '↖ слева сверху' },
  { id: 'tr', name: '↗ справа сверху' },
  { id: 'bl', name: '↙ слева снизу' },
  { id: 'br', name: '↘ справа снизу' },
];

/** The last settled value: a slider on the move does not ask for a frame at every step. */
export function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

export function Slider({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <label className="styler-slider">
      <span>{label}</span>
      <input type="range" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <output>{min < 0 && value > 0 ? `+${value}` : value}</output>
    </label>
  );
}

export function StyleClip({ c, player, onChange }: { c: ThreadCandidate; player: () => HTMLVideoElement | null; onChange: () => void }) {
  const file = c.clip!.file;
  const [style, setStyle] = useState<ClipStyle | null>(null);
  const [logo, setLogo] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const { busy, problem, ask } = useAsk(onChange);
  const failed = c.job?.kind === 'style' && c.job.state === 'error' ? c.job.error : null;
  // Another file came from the server: the settings on the screen would be about the old one.
  useEffect(() => setStyle(null), [file.clipId, file.bytes]);

  if (isOpen(c) && c.job?.kind === 'style') return <Progress c={c} onChange={onChange} />;
  if (!style) {
    const open = () =>
      ask(async () => {
        const last = await fetchClipStyle();
        setLogo(last.logo);
        setAt(player()?.currentTime ?? 0);
        const start = file.style ?? last.style;
        setStyle(last.logo ? start : { ...start, logo: 'none' });
        return null;
      });
    return (
      <>
        {(problem ?? failed) && <p className="run-note is-error">{problem ?? failed}</p>}
        <button type="button" className="btn" disabled={busy || isOpen(c)} onClick={() => void open()}>
          Оформить
        </button>
      </>
    );
  }
  return <Editor {...{ c, style, setStyle, logo, setLogo, at, busy }} problem={problem ?? failed} takeFrame={() => setAt(player()?.currentTime ?? 0)} apply={(s) => void ask(() => askStyle(file.clipId, s)).then((ok) => ok && setStyle(null))} />;
}

interface EditorProps {
  c: ThreadCandidate;
  style: ClipStyle;
  setStyle: (s: ClipStyle | null) => void;
  logo: string | null;
  setLogo: (name: string | null) => void;
  at: number;
  busy: boolean;
  problem: string | null;
  takeFrame: () => void;
  apply: (s: ClipStyle) => void;
}

function Editor({ c, style, setStyle, logo, setLogo, at, busy, problem, takeFrame, apply }: EditorProps) {
  const file = c.clip!.file;
  const picker = useRef<HTMLInputElement>(null);
  const [upload, setUpload] = useState<{ busy: boolean; problem: string | null }>({ busy: false, problem: null });
  const src = useSettled(previewUrl(file.clipId, style, at, logo), 300);
  const [broken, setBroken] = useState<string | null>(null);

  const set = (part: Partial<ClipStyle>) => setStyle({ ...style, ...part });
  const width = file.cleanWidth ?? 0;
  const height = file.cleanHeight ?? 0;
  const wide = width * 16 > height * 9;
  const same = JSON.stringify(style) === JSON.stringify({ ...style, ...(file.style ?? PLAIN_STYLE) });

  const send = async (picked: File) => {
    if (picked.size > LOGO_MAX_BYTES) return setUpload({ busy: false, problem: 'Картинка больше 2 МБ.' });
    setUpload({ busy: true, problem: null });
    try {
      const refused = await uploadLogo(picked);
      if (!refused) {
        setLogo((await fetchClipStyle()).logo);
        if (style.logo === 'none') set({ logo: 'br' });
      }
      setUpload({ busy: false, problem: refused });
    } catch {
      setUpload({ busy: false, problem: FAILED });
    }
  };

  return (
    <div className="trim styler">
      <div className="styler-view">
        {broken === src ? <p className="run-note is-error">Кадр не получился.</p> : <img src={src} alt="Кадр клипа с этим оформлением" onError={() => setBroken(src)} />}
        <button type="button" className="chip" title="Показать место, где сейчас стоит плеер" onClick={takeFrame}>
          кадр из плеера
        </button>
      </div>
      <div className="styler-controls">
        <span className="foot-label">Кадр</span>
        <div className="views">
          <button type="button" className={style.frame === 'source' ? 'chip is-on' : 'chip'} aria-pressed={style.frame === 'source'} onClick={() => set({ frame: 'source' })}>
            как в ролике
          </button>
          <button type="button" className={style.frame === 'vertical' ? 'chip is-on' : 'chip'} aria-pressed={style.frame === 'vertical'} onClick={() => style.frame !== 'vertical' && set({ frame: 'vertical', byFace: true })}>
            вертикальный 9:16
          </button>
        </div>
        {style.frame === 'vertical' && wide && (
          <div className="views">
            <button type="button" className={style.byFace ? 'chip is-on' : 'chip'} aria-pressed={Boolean(style.byFace)} onClick={() => set({ byFace: true })}>
              по лицу, само
            </button>
            <button type="button" className={style.byFace ? 'chip' : 'chip is-on'} aria-pressed={!style.byFace} onClick={() => set({ byFace: false })}>
              место вручную
            </button>
          </div>
        )}
        {style.frame === 'vertical' && wide && style.byFace && <p className="story-note">Пока показана середина кадра. Где стоит лицо, панель посмотрит после «Применить»; потом место можно поправить вручную.</p>}
        {style.frame === 'vertical' && wide && !style.byFace && <Slider label="Левее / правее" value={style.shift} min={0} max={100} onChange={(shift) => set({ shift })} />}
        {style.frame === 'vertical' && height > 0 && height < 720 && <p className="run-note is-warn">Исходник {height}p: вертикальный кадр будет нерезким.</p>}

        <span className="foot-label">Логотип</span>
        <div className="views">
          {PLACES.map((p) => (
            <button key={p.id} type="button" className={style.logo === p.id ? 'chip is-on' : 'chip'} aria-pressed={style.logo === p.id} disabled={p.id !== 'none' && !logo} onClick={() => set({ logo: p.id })}>
              {p.name}
            </button>
          ))}
        </div>
        <div className="styler-logo">
          {logo && <img src={logoUrl(logo)} alt="Логотип" />}
          <button type="button" className="btn" disabled={upload.busy} onClick={() => picker.current?.click()}>
            {upload.busy ? 'Загружаю…' : logo ? 'Заменить логотип' : 'Загрузить логотип'}
          </button>
          <input
            ref={picker}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={(e) => {
              const picked = e.target.files?.[0];
              e.target.value = ''; // The same file chosen again must count as a choice.
              if (picked) void send(picked);
            }}
          />
        </div>
        {!logo && <p className="story-note">Лучше PNG с прозрачным фоном, до 2 МБ.</p>}
        {upload.problem && <p className="run-note is-error">{upload.problem}</p>}
        {style.logo !== 'none' && <Slider label="Размер" value={style.logoSize} min={LOGO_SIZE.min} max={LOGO_SIZE.max} onChange={(logoSize) => set({ logoSize })} />}

        <span className="foot-label">Цвет</span>
        <Slider label="Яркость" value={style.brightness} min={-COLOUR_LIMIT} max={COLOUR_LIMIT} onChange={(brightness) => set({ brightness })} />
        <Slider label="Контраст" value={style.contrast} min={-COLOUR_LIMIT} max={COLOUR_LIMIT} onChange={(contrast) => set({ contrast })} />
        <Slider label="Насыщенность" value={style.saturation} min={-COLOUR_LIMIT} max={COLOUR_LIMIT} onChange={(saturation) => set({ saturation })} />
      </div>
      <div className="post-actions">
        {/* The same look may be wanted again after the logo was replaced, so only a plain one is refused. */}
        <button type="button" className="btn btn-solid" disabled={busy || isOpen(c) || (same && isPlain(style))} onClick={() => apply(style)}>
          Применить
        </button>
        {file.style && (
          <button type="button" className="btn" disabled={busy || isOpen(c)} onClick={() => apply(PLAIN_STYLE)}>
            Снять оформление
          </button>
        )}
        <button type="button" className="btn" onClick={() => setStyle(null)}>
          Отмена
        </button>
      </div>
      {problem && <p className="run-note is-error">{problem}</p>}
    </div>
  );
}

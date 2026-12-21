/** Videos from YouTube: the stretch is fetched by the server with the cookies of an account, saved as a file or opened in "Видео". */
import { clock, parseStretch, timecodes, watchUrl, WHOLE_MAX_S, type HelperState, type VideoItem } from '@xdao/shared';
import { useCallback, useEffect, useState } from 'react';
import { addVideoLink, dropHelper, dropYoutubeCookies, fetchHelper, fetchVideos, sendYoutubeCookies, videoUrl } from './api';
import { go } from './route';
import { useAsk } from './Writing';

/** Chooses the cookies file and sends it. */
function CookiesFile({ solid, label, onDone }: { solid: boolean; label: string; onDone: () => void }) {
  const { busy, problem, ask } = useAsk(onDone);
  return (
    <>
      <label className={solid ? 'btn btn-solid file-btn' : 'quiet-btn file-btn'} aria-disabled={busy}>
        {busy ? 'Проверяю файл…' : label}
        <input
          type="file"
          accept=".txt,text/plain"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void ask(() => sendYoutubeCookies(file));
          }}
        />
      </label>
      {problem && <p className="run-note is-error">{problem}</p>}
    </>
  );
}

/** Who fetches from YouTube: one line when it works, the way to make it work when nobody does. */
export function YoutubeAccess({ state, onChange }: { state: HelperState; onChange: () => void }) {
  const { busy, problem, ask } = useAsk(onChange);
  const [sure, setSure] = useState(false);
  const off = (drop: () => Promise<string | null>) => (
    <button type="button" className="quiet-btn" disabled={busy} onBlur={() => setSure(false)} onClick={() => (sure ? void ask(drop) : setSure(true))}>
      {sure ? 'Точно убрать?' : 'Убрать'}
    </button>
  );
  if (state === 'server') {
    return (
      <div className="youtube-access">
        <p className="story-note">YouTube качает сервер, со входом по cookies аккаунта.</p>
        <CookiesFile solid={false} label="Заменить cookies" onDone={onChange} />
        {off(dropYoutubeCookies)}
        {problem && <p className="run-note is-error">{problem}</p>}
      </div>
    );
  }
  if (state === 'on' || state === 'asleep') {
    return (
      <p className="story-note">
        {state === 'on' ? 'Загрузчик на Mac подключён.' : 'Загрузчик на Mac не отвечает: включите компьютер, и загрузка пойдёт сама.'} {off(dropHelper)}
      </p>
    );
  }
  return (
    <div className="connect-mac">
      <p className="story-note">YouTube не отдаёт файлы серверу, пока тот не вошёл в аккаунт. Дайте ему cookies аккаунта YouTube, как вашему боту. Это делается один раз, а потом снова, когда YouTube их сбросит.</p>
      <ol>
        <li>
          Поставьте в Chrome расширение{' '}
          <a href="https://chromewebstore.google.com/search/Get%20cookies.txt%20LOCALLY" target="_blank" rel="noreferrer">
            Get cookies.txt LOCALLY
          </a>
          .
        </li>
        <li>Откройте youtube.com и войдите в аккаунт. Лучше в запасной: файл даёт вход в него.</li>
        <li>Нажмите на значок расширения, потом Export. Скачается файл cookies.txt.</li>
        <li>
          <CookiesFile solid label="Загрузить cookies.txt" onDone={onChange} />
        </li>
      </ol>
      <p className="story-note">Файл лежит только на сервере, панель его никому не показывает.</p>
    </div>
  );
}

interface Props {
  youtubeId: string;
  name: string;
  from: number | null;
  to: number | null;
  durationS: number | null;
}

/** Two ways to take a found video, with the times that can be typed over. */
export function TakeFromYoutube({ youtubeId, name, from, to, durationS }: Props) {
  const known = from !== null && to !== null ? timecodes(from, to) : '';
  const [typed, setTyped] = useState<string | null>(null);
  // Times found or marked meanwhile take the place of the ones typed before them.
  useEffect(() => setTyped(null), [known]);
  const text = typed ?? known;
  const stretch = !text.trim() ? null : typed === null && from !== null ? { startS: from, endS: to } : parseStretch(text);
  const unread = text.trim() !== '' && !stretch;
  const long = !stretch && !unread && (durationS ?? 0) > WHOLE_MAX_S;

  const [helper, setHelper] = useState<HelperState | null>(null);
  /** The file wanted on the disk: its number, and what is known of it. */
  const [wanted, setWanted] = useState<{ id: number; video: VideoItem | null } | null>(null);
  const { busy, problem, ask } = useAsk(() => undefined);
  const look = useCallback(() => fetchHelper().then(setHelper, () => undefined), []);

  const take = (goal: 'file' | 'edit') =>
    ask(async () => {
      const got = await addVideoLink(watchUrl(youtubeId), stretch, name);
      if (typeof got === 'string') return got;
      // Straight to the tab, whether the file has come or not: it is waited for there.
      if (goal === 'edit') go(['videos', got.id]);
      else {
        setWanted({ id: got.id, video: null });
        void look();
      }
      return null;
    });

  const id = wanted?.id ?? null;
  const ready = Boolean(wanted?.video?.source);
  const failed = wanted?.video && !wanted.video.work && !wanted.video.source ? (wanted.video.error ?? 'Ролик не скачался.') : null;
  useEffect(() => {
    if (id === null || ready || failed) return;
    const timer = setInterval(() => {
      void fetchVideos().then(
        (d) => {
          setHelper(d.helper);
          const video = d.videos.find((v) => v.id === id);
          if (video) setWanted((was) => (was?.id === id ? { id, video } : was));
        },
        () => undefined,
      );
    }, 2000);
    return () => clearInterval(timer);
  }, [id, ready, failed]);
  useEffect(() => {
    if (id === null || !ready) return;
    const link = document.createElement('a');
    link.href = `${videoUrl(id, 'source')}&download=1`;
    link.download = '';
    link.click();
    setWanted(null);
  }, [id, ready]);

  return (
    <div className="take">
      <div className="post-actions">
        <button type="button" className="btn btn-solid" disabled={busy || unread || long || (wanted !== null && !failed)} onClick={() => void take('file')}>
          {wanted !== null && !failed ? (wanted.video?.work?.running ? 'Качается…' : 'В очереди…') : 'Скачать отрезок'}
        </button>
        <button type="button" className="btn btn-solid" disabled={busy || unread || long} onClick={() => void take('edit')}>
          В уникализатор
        </button>
        <input className="take-times" placeholder="0:15-1:20" aria-label="Таймкоды отрезка" aria-invalid={unread} value={text} onChange={(e) => setTyped(e.target.value)} />
      </div>
      {unread && <p className="run-note is-error">Таймкоды не читаются. Нужно так: 0:15-1:20</p>}
      {long && <p className="story-note">Ролик длинный ({clock(durationS!)}), впишите таймкоды отрезка.</p>}
      {!text.trim() && !long && <p className="story-note">Без таймкодов возьмётся весь ролик.</p>}
      {(problem ?? failed) && <p className="run-note is-error">{problem ?? failed}</p>}
      {helper === 'none' && <YoutubeAccess state={helper} onChange={look} />}
    </div>
  );
}

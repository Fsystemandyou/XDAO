import type { ThreadLog as Log } from '@xdao/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchThreadLog } from './api';
import { useRefresh } from './Writing';

const OVER = new Set<Log['status']>(['done', 'partial', 'failed']);
const MARK: Record<Log['events'][number]['kind'], string> = { step: '•', info: '•', good: '✓', drop: '×', wait: '…' };
const hm = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

function about(log: Log): string {
  if (log.status === 'queued') return 'Нить ждёт очереди: читается пост или заняты другие нити.';
  if (OVER.has(log.status)) return log.error ?? `Закончено. Героев нашлось: ${log.heroes}.`;
  const minutes = log.startedAt ? Math.max(0, Math.floor((Date.now() - Date.parse(log.startedAt)) / 60_000)) : 0;
  return [
    `${log.status === 'clipping' ? 'Ищу клипы' : 'Ищу героев'}, идёт ${minutes} мин.`,
    log.usually && `Обычно ${log.usually.low}–${log.usually.high} мин.`,
    log.heroes > 0 ? `Героев уже ${log.heroes}.` : log.firstHero && `Первые герои появляются через ${log.firstHero.low}–${log.firstHero.high} мин.`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** The search as it goes: the plot, the names, who was turned down and why. Closing the window stops nothing. */
export function ThreadLog({ id, onClose, onOpen }: { id: number; onClose: () => void; onOpen?: (threadId: number) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLOListElement>(null);
  // Follows the newest line until the reader scrolls up.
  const follow = useRef(true);
  const [log, setLog] = useState<Log | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => dialog.current?.showModal(), []);
  const load = useCallback(
    () =>
      fetchThreadLog(id)
        .then((l) => {
          setLog(l);
          setError(null);
        })
        .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Журнал не загрузился.')),
    [id],
  );
  useEffect(() => void load(), [load]);
  useRefresh(load, log === null || !OVER.has(log.status), 60_000);
  const last = log?.events.at(-1)?.id;
  useEffect(() => {
    if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [last]);

  return (
    <dialog
      ref={dialog}
      className="window thread-log"
      aria-label="Поиск героев"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialog.current) dialog.current?.close();
      }}
    >
      <div className="window-body">
        <header className="window-head">
          <b>Поиск героев</b>
          <button type="button" className="btn" aria-label="Закрыть" title="Поиск продолжится" onClick={() => dialog.current?.close()}>
            ×
          </button>
        </header>
        <p className="story-note">{log ? about(log) : 'Загружаю журнал…'}</p>
        {error && <p className="run-note is-error">{error}</p>}
        {log && log.events.length === 0 && <p className="story-note">{OVER.has(log.status) ? 'У этой нити журнала нет: она шла до того, как панель начала его вести.' : 'Записей пока нет.'}</p>}
        {log && log.events.length > 0 && (
          <ol
            ref={list}
            className="log-lines"
            role="log"
            onScroll={(e) => {
              const el = e.currentTarget;
              follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            }}
          >
            {log.events.map((e) => (
              <li key={e.id} className={`log-${e.kind}`}>
                <time dateTime={e.at}>{hm(e.at)}</time>
                <span aria-hidden="true">{MARK[e.kind]}</span>
                <span>{e.text}</span>
              </li>
            ))}
          </ol>
        )}
        {onOpen && log && log.heroes > 0 && (
          <div className="post-actions">
            <button type="button" className="btn btn-solid" onClick={() => onOpen(id)}>
              Открыть нить: {log.heroes}
            </button>
          </div>
        )}
      </div>
    </dialog>
  );
}

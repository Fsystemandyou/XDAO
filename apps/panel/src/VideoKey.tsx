import { useState } from 'react';
import { sendVideoKey } from './api';
import { useAsk } from './Writing';

/**
 * The key the videos are watched with, put in once by the operator. Three steps and one field; the key goes to the
 * server, is tried there, and is never shown again.
 */
export function VideoKey({ onChange, has = false }: { onChange: () => void; has?: boolean }) {
  const { busy, problem, ask } = useAsk(onChange);
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  if (!open) {
    return (
      <div className="post-actions">
        <button type="button" className={has ? 'quiet-btn' : 'btn btn-solid'} onClick={() => setOpen(true)}>
          {has ? 'Сменить ключ Gemini' : 'Включить таймкоды'}
        </button>
        {!has && <span className="story-note">ИИ сам посмотрит ролик и назовёт отрезок. Нужен бесплатный ключ Google, один раз.</span>}
      </div>
    );
  }
  return (
    <form
      className="posted-form"
      onSubmit={(e) => {
        e.preventDefault();
        void ask(() => sendVideoKey(key.trim())).then((ok) => {
          if (!ok) return;
          setKey('');
          setOpen(false);
        });
      }}
    >
      <p className="story-note">
        1. Откройте{' '}
        <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
          aistudio.google.com/apikey
        </a>{' '}
        и войдите в Google. 2. Нажмите «Create API key» и скопируйте ключ. 3. Вставьте его сюда.
      </p>
      <input type="password" autoComplete="off" autoFocus value={key} placeholder="Ключ Gemini" aria-label="Ключ Gemini" spellCheck={false} onChange={(e) => setKey(e.target.value)} />
      <button type="submit" className="btn btn-solid" disabled={busy || key.trim().length < 20}>
        {busy ? 'Проверяю…' : 'Сохранить'}
      </button>
      <button type="button" className="btn" onClick={() => setOpen(false)}>
        Отмена
      </button>
      {problem && <p className="run-note is-error">{problem}</p>}
      <p className="story-note">Ключ хранится только на сервере. Бесплатно до 8 часов роликов в сутки. Google получает ссылку на ролик и историю героя и на бесплатном ключе может использовать их для улучшения своих продуктов.</p>
    </form>
  );
}

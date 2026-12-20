import { useEffect, useRef, useState, type FormEvent } from 'react';
import { login } from './api';
import { Mark, Wordmark } from './Logo';

/**
 * The server forgets who is signed in when it is restarted, and it is restarted for every update.
 * The panel stays as it is behind this window, with every text being typed in it: only the password is asked again.
 */
export function LoginAgain({ onDone }: { onDone: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    // Escape must not close it: the panel behind cannot do anything until the password is entered. A browser lets a
    // page hold Escape back only once in a row, so a window closed all the same is opened again at once.
    <dialog
      ref={dialog}
      className="window login-again"
      aria-label="Вход в панель"
      onCancel={(e) => e.preventDefault()}
      onClose={() => {
        if (dialog.current?.isConnected && !dialog.current.open) dialog.current.showModal();
      }}
    >
      <p className="login-again-note">Сервер панели перезапускался, поэтому вход нужно повторить. Всё, что вы набрали, осталось на месте.</p>
      <Login onDone={onDone} plain />
    </dialog>
  );
}

/** Shown instead of the panel until the shared password is entered. */
export function Login({ onDone, plain = false }: { onDone: () => void; plain?: boolean }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const refusal = await login(password);
      if (refusal) setError(refusal);
      else onDone();
    } catch {
      setError('Сервер не отвечает. Проверьте соединение и повторите.');
    }
    setBusy(false);
  };

  const form = (
      <form className="inline-form" onSubmit={submit}>
        <label className="grow">
          <span>Пароль панели</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus />
        </label>
        <button type="submit" className="btn btn-solid" disabled={busy || !password}>
          Войти
        </button>
      </form>
  );
  const trouble = error && (
    <p className="run-note is-error" role="alert">
      {error}
    </p>
  );
  if (plain) {
    return (
      <>
        {form}
        {trouble}
      </>
    );
  }
  return (
    <main className="page login">
      <Mark className="login-back" />
      <h1>
        <Mark className="login-mark" />
        <Wordmark className="login-name" />
      </h1>
      {form}
      {trouble}
    </main>
  );
}

import { useState, type FormEvent } from 'react';
import { login } from './api';

/** Shown instead of the panel until the shared password is entered. */
export function Login({ onDone }: { onDone: () => void }) {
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

  return (
    <main className="page login">
      <h1>X DAO</h1>
      <form className="inline-form" onSubmit={submit}>
        <label className="grow">
          <span>Пароль панели</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus />
        </label>
        <button type="submit" className="btn btn-solid" disabled={busy || !password}>
          Войти
        </button>
      </form>
      {error && (
        <p className="run-note is-error" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}

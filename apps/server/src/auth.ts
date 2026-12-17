/**
 * Password login for the panel. One shared password from .env (PANEL_PASSWORD),
 * sessions kept in memory: after a server restart everyone signs in again.
 * No database and no web framework in this file, so it can be tested alone.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'xdao_session';
const SESSION_MS = 7 * 24 * 3_600_000;
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60_000;
export const MIN_PASSWORD_LENGTH = 12;

export type LoginResult = { ok: true; token: string } | { ok: false; error: string; retryAfterS?: number };

export class Auth {
  private readonly sessions = new Map<string, number>();
  private readonly failures = new Map<string, { count: number; lockedUntil: number }>();

  constructor(
    private readonly password: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** Without a password the panel is open; the server then only listens on the machine itself. */
  get enabled(): boolean {
    return this.password.length > 0;
  }

  private matches(input: string): boolean {
    // Compare digests so the check takes the same time whatever the input is.
    const a = createHash('sha256').update(input).digest();
    const b = createHash('sha256').update(this.password).digest();
    return timingSafeEqual(a, b);
  }

  /** `client` is the caller's address: wrong passwords are counted per address. */
  login(client: string, input: string): LoginResult {
    const now = this.now();
    const record = this.failures.get(client);
    if (record && record.lockedUntil > now) {
      const retryAfterS = Math.ceil((record.lockedUntil - now) / 1000);
      return { ok: false, error: `Слишком много неверных попыток. Повторите через ${Math.ceil(retryAfterS / 60)} мин.`, retryAfterS };
    }

    if (!this.matches(input)) {
      const count = (record && record.lockedUntil <= now && record.count >= MAX_FAILURES ? 0 : (record?.count ?? 0)) + 1;
      this.failures.set(client, { count, lockedUntil: count >= MAX_FAILURES ? now + LOCK_MS : 0 });
      return { ok: false, error: 'Неверный пароль.' };
    }

    this.failures.delete(client);
    const token = randomBytes(32).toString('hex');
    this.sessions.set(token, now + SESSION_MS);
    return { ok: true, token };
  }

  valid(token: string | undefined): boolean {
    if (!token) return false;
    const expires = this.sessions.get(token);
    if (expires === undefined) return false;
    if (expires <= this.now()) {
      this.sessions.delete(token);
      return false;
    }
    return true;
  }

  logout(token: string | undefined): void {
    if (token) this.sessions.delete(token);
  }
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** `secure` must be true whenever the panel is reached over HTTPS. */
export function sessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}${secure ? '; Secure' : ''}`;
}

export function clearedCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function isLoopback(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

/**
 * Refuses unsafe setups: a panel reachable from other machines must have a
 * password of a sensible length. Returns the reason, or null when all is well.
 */
export function startupProblem(host: string, password: string, behindProxy = false): string | null {
  // Behind Caddy the panel listens on the machine itself and is open to the whole internet all the same.
  if (isLoopback(host) && !behindProxy) return null;
  if (!password && behindProxy) return 'TRUST_PROXY=1 открывает панель через домен, но PANEL_PASSWORD не задан. Задайте пароль в .env или верните TRUST_PROXY=0.';
  if (!password) return `HOST=${host} открывает панель для других компьютеров, но PANEL_PASSWORD не задан. Задайте пароль в .env или верните HOST=127.0.0.1.`;
  if (password.length < MIN_PASSWORD_LENGTH) return `PANEL_PASSWORD короче ${MIN_PASSWORD_LENGTH} знаков. Для панели, открытой наружу, нужен пароль длиннее.`;
  return null;
}

/** Open without a session: signing in itself and the question "am I signed in". */
const OPEN_ROUTES = new Set(['/api/login', '/api/session']);

/**
 * Does this request need a session? Decided by the route that was found, not by the spelling of the
 * address: "/%61pi/..." leads to the same route as "/api/..." but does not look like it.
 */
export const needsSession = (route: string | undefined): boolean => route !== undefined && route.startsWith('/api/') && !OPEN_ROUTES.has(route);

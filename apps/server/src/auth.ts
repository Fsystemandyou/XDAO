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

/**
 * Whom wrong passwords are counted for. A home or a server on IPv6 has billions of addresses of its own,
 * all beginning alike: counted one by one, each would get its five tries.
 */
export function clientKey(address: string): string {
  const a = address.trim().toLowerCase();
  if (!a.includes(':') || a.startsWith('::ffff:')) return a;
  const [head = '', tail = ''] = a.split('::');
  const groups = head.split(':').filter(Boolean);
  // "::" stands for the zero groups left out.
  const last = tail.split(':').filter(Boolean);
  const missing = 8 - groups.length - last.length;
  return [...groups, ...Array<string>(Math.max(0, a.includes('::') ? missing : 0)).fill('0'), ...last].slice(0, 4).join(':') + '::/64';
}

/** Records of wrong passwords are forgotten this long after the last of them. */
const FORGET_MS = 24 * 3_600_000;

export class Auth {
  private readonly sessions = new Map<string, number>();
  private readonly failures = new Map<string, { count: number; lockedUntil: number; at: number }>();

  /** Sessions that ran out and old records of wrong passwords: without this both lists only grow. */
  private forget(now: number): void {
    for (const [token, expires] of this.sessions) if (expires <= now) this.sessions.delete(token);
    for (const [client, record] of this.failures) if (record.lockedUntil <= now && now - record.at > FORGET_MS) this.failures.delete(client);
  }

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

  /** `address` is the caller's address: wrong passwords are counted per address, an IPv6 one by its /64 (see clientKey). */
  login(address: string, input: string): LoginResult {
    const now = this.now();
    const client = clientKey(address);
    if (this.failures.size + this.sessions.size > 500) this.forget(now);
    const record = this.failures.get(client);
    if (record && record.lockedUntil > now) {
      const retryAfterS = Math.ceil((record.lockedUntil - now) / 1000);
      return { ok: false, error: `Слишком много неверных попыток. Повторите через ${Math.ceil(retryAfterS / 60)} мин.`, retryAfterS };
    }

    if (!this.matches(input)) {
      const count = (record && record.lockedUntil <= now && record.count >= MAX_FAILURES ? 0 : (record?.count ?? 0)) + 1;
      this.failures.set(client, { count, lockedUntil: count >= MAX_FAILURES ? now + LOCK_MS : 0, at: now });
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

/**
 * What every answer tells the browser. The panel loads its code and styles only from itself, shows pictures
 * from anywhere (posts, Wikipedia), embeds only the players of YouTube and X, and cannot itself be put into
 * a frame of another site (a hidden frame is how a click is stolen). A link out names the panel's site at most,
 * never the page: YouTube's player refuses to play when it is told nothing at all.
 */
export const PAGE_HEADERS: Record<string, string> = {
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    'frame-src https://www.youtube.com https://www.youtube-nocookie.com https://platform.twitter.com',
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
};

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
  // The addresses a proxy writes into a request are believed only from this machine: on an open port anybody could write them.
  if (behindProxy && !isLoopback(host)) return `TRUST_PROXY=1 значит, что перед панелью стоит Caddy на этой же машине, а HOST=${host} открывает её в обход него. Верните HOST=127.0.0.1 или TRUST_PROXY=0.`;
  if (!password && behindProxy) return 'TRUST_PROXY=1 открывает панель через домен, но PANEL_PASSWORD не задан. Задайте пароль в .env или верните TRUST_PROXY=0.';
  if (!password) return `HOST=${host} открывает панель для других компьютеров, но PANEL_PASSWORD не задан. Задайте пароль в .env или верните HOST=127.0.0.1.`;
  if (password.length < MIN_PASSWORD_LENGTH) return `PANEL_PASSWORD короче ${MIN_PASSWORD_LENGTH} знаков. Для панели, открытой наружу, нужен пароль длиннее.`;
  return null;
}

const one = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);

/** The name in a Host header or an address, without the port: "[::1]:8080" gives "::1". */
function hostName(value: string): string {
  const v = value.trim().toLowerCase();
  if (v.startsWith('[')) return v.slice(1, v.indexOf(']') === -1 ? undefined : v.indexOf(']'));
  return v.replace(/:\d+$/, '');
}

/**
 * A panel without a password is for the browser of this very machine, opened by the machine's own name.
 * A page of another site can point a name of its own at 127.0.0.1 and so become "the same site" for the
 * browser; it cannot make the browser say that the name is localhost.
 */
export function askedLocally(host: string | string[] | undefined): boolean {
  const name = one(host);
  return name !== undefined && isLoopback(hostName(name));
}

/**
 * Is a request that changes something sent by a page of another origin? Browsers say where a request
 * comes from themselves, a page cannot forge it. "same-site" is another origin too: a page on a
 * neighbouring subdomain, or another program on this machine's own address. A program that is not a
 * browser sends neither header and is let through: it has no cookie of the operator to borrow.
 */
export function fromAnotherOrigin(headers: { 'sec-fetch-site'?: string | string[]; origin?: string | string[]; host?: string | string[] }): boolean {
  const site = one(headers['sec-fetch-site']);
  if (site !== undefined) return site !== 'same-origin' && site !== 'none';
  const origin = one(headers.origin);
  if (origin === undefined) return false;
  try {
    return new URL(origin).host.toLowerCase() !== (one(headers.host) ?? '').trim().toLowerCase();
  } catch {
    return true;
  }
}

/**
 * Open without a session: signing in itself, the question "am I signed in", and the program on the operator's computer
 * that fetches videos. Its two files hold nothing secret, and its requests carry a key of their own (videos/helper.ts).
 */
const OPEN_ROUTES = new Set(['/api/login', '/api/session', '/api/helper/install.sh', '/api/helper/run.sh', '/api/helper/next', '/api/helper/:id/fail', '/api/helper/:id/file']);

/**
 * Does this request need a session? Decided by the route that was found, not by the spelling of the
 * address: "/%61pi/..." leads to the same route as "/api/..." but does not look like it.
 */
export const needsSession = (route: string | undefined): boolean => route !== undefined && route.startsWith('/api/') && !OPEN_ROUTES.has(route);

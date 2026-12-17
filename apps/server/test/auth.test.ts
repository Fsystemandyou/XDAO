import Fastify from 'fastify';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Auth, SESSION_COOKIE, clearedCookie, readCookie, sessionCookie, startupProblem, needsSession } from '../src/auth';

describe('panel login', () => {
  it('is off without a password', () => {
    assert.equal(new Auth('').enabled, false);
    assert.equal(new Auth('long-enough-pass').enabled, true);
  });

  it('gives a session for the right password and nothing for a wrong one', () => {
    const auth = new Auth('correct horse battery');
    const bad = auth.login('1.1.1.1', 'correct horse batterx');
    assert.deepEqual(bad, { ok: false, error: 'Неверный пароль.' });
    const good = auth.login('1.1.1.1', 'correct horse battery');
    assert.ok(good.ok);
    assert.equal(good.ok && good.token.length, 64);
    assert.ok(good.ok && auth.valid(good.token));
    assert.equal(auth.valid('made-up-token'), false);
    assert.equal(auth.valid(undefined), false);
  });

  it('ends a session on logout and after a week', () => {
    let clock = 0;
    const auth = new Auth('correct horse battery', () => clock);
    const a = auth.login('c', 'correct horse battery');
    const b = auth.login('c', 'correct horse battery');
    assert.ok(a.ok && b.ok);
    if (!a.ok || !b.ok) return;
    auth.logout(a.token);
    assert.equal(auth.valid(a.token), false);
    clock = 7 * 24 * 3_600_000 - 1;
    assert.equal(auth.valid(b.token), true);
    clock += 1;
    assert.equal(auth.valid(b.token), false);
  });

  it('locks an address after five wrong passwords, even for the right one, then lets it try again', () => {
    let clock = 0;
    const auth = new Auth('correct horse battery', () => clock);
    for (let i = 0; i < 5; i++) assert.equal(auth.login('9.9.9.9', 'nope').ok, false);
    const locked = auth.login('9.9.9.9', 'correct horse battery');
    assert.equal(locked.ok, false);
    assert.ok(!locked.ok && locked.retryAfterS === 900);
    // Another address is not affected.
    assert.equal(auth.login('8.8.8.8', 'correct horse battery').ok, true);
    clock = 15 * 60_000;
    assert.equal(auth.login('9.9.9.9', 'nope').ok, false); // counts from one again, not locked at once
    assert.equal(auth.login('9.9.9.9', 'correct horse battery').ok, true);
  });

  it('reads and writes the session cookie', () => {
    assert.equal(readCookie(`theme=dark; ${SESSION_COOKIE}=abc123; other=1`, SESSION_COOKIE), 'abc123');
    assert.equal(readCookie('theme=dark', SESSION_COOKIE), undefined);
    assert.equal(readCookie(undefined, SESSION_COOKIE), undefined);
    assert.ok(sessionCookie('t', true).includes('HttpOnly') && sessionCookie('t', true).endsWith('; Secure'));
    assert.ok(!sessionCookie('t', false).includes('Secure'));
    assert.ok(clearedCookie().includes('Max-Age=0'));
  });

  it('refuses to open the panel to other machines without a proper password', () => {
    assert.equal(startupProblem('127.0.0.1', ''), null);
    assert.equal(startupProblem('localhost', ''), null);
    assert.ok(startupProblem('0.0.0.0', '')?.includes('PANEL_PASSWORD не задан'));
    assert.ok(startupProblem('0.0.0.0', 'short')?.includes('короче'));
    assert.equal(startupProblem('0.0.0.0', 'long-enough-pass'), null);
    assert.ok(startupProblem('127.0.0.1', '', true)?.includes('PANEL_PASSWORD не задан'));
    assert.ok(startupProblem('127.0.0.1', 'short', true)?.includes('короче'));
    assert.equal(startupProblem('127.0.0.1', 'long-enough-pass', true), null);
  });
});

describe('what is closed by the password', () => {
  it('cannot be reached by another spelling of the address', async () => {
    const app = Fastify();
    app.addHook('onRequest', async (req, reply) => {
      if (needsSession(req.routeOptions.url)) return reply.code(401).send();
    });
    app.get('/api/threads/:id', async () => 'secret');
    app.get('/api/session', async () => 'open');
    app.get('/', async () => 'page');
    for (const url of ['/api/threads/1', '/%61pi/threads/1', '/api/%74hreads/1', '/api/threads/1?x=/api/session']) {
      assert.equal((await app.inject({ url })).statusCode, 401, url);
    }
    for (const url of ['/api/session', '/']) assert.equal((await app.inject({ url })).statusCode, 200, url);
    await app.close();
  });
});

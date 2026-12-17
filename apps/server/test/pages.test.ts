import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { publicPage, sameArticle } from '../src/web/pages';

describe('pages found on the web', () => {
  it('lets in ordinary public sites only', () => {
    for (const ok of ['https://www.bbc.com/news/1', 'http://archive.sltrib.com/a?id=1', 'https://netflix.com/x']) assert.ok(publicPage(ok), ok);
    for (const bad of ['http://127.0.0.1/x', 'http://localhost/x', 'http://10.0.0.5/', 'http://[::1]/', 'http://2130706433/', 'http://server/x', 'http://nas.local/', 'https://a.com:8080/', 'https://u:p@a.com/', 'file:///C:/xdao/.env', '/go/v1/abc', 'https://x.com/a/status/1', 'https://www.youtube.com/watch?v=1'])
      assert.equal(publicPage(bad), null, bad);
  });

  it('knows the same article under two addresses, and two articles told apart by a number', () => {
    assert.equal(sameArticle('https://www.buzzfeed.com/a/b/?utm_source=x'), sameArticle('https://buzzfeed.com/a/b'));
    assert.notEqual(sameArticle('https://archive.sltrib.com/article.php?id=1'), sameArticle('https://archive.sltrib.com/article.php?id=2'));
  });
});

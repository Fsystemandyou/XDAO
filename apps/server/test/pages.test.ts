import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { privateAddress, publicPage, sameArticle } from '../src/web/pages';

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

describe('addresses behind a name', () => {
  it('knows this machine and private networks, in both kinds of address', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', 'fc00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', 'ff02::1']) {
      assert.equal(privateAddress(ip), true, ip);
    }
    for (const ip of ['8.8.8.8', '172.15.0.1', '172.32.0.1', '100.63.0.1', '100.128.0.1', '192.167.1.1', '151.101.1.1', '2606:4700::1111', '2a00:1450:4001::200e', '::ffff:8.8.8.8']) {
      assert.equal(privateAddress(ip), false, ip);
    }
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { join } from 'node:path';
import { browserCandidates, parseChannel, plainWindowArgs, profileDirFor } from '../src/collector/browser';

describe('browser the agents use', () => {
  it('reads the channel from .env and ignores anything else', () => {
    assert.equal(parseChannel('msedge'), 'msedge');
    assert.equal(parseChannel(' Edge '), 'msedge');
    assert.equal(parseChannel('chrome'), 'chrome');
    assert.equal(parseChannel(''), '');
    assert.equal(parseChannel(undefined), '');
    assert.equal(parseChannel('firefox'), '');
  });

  it('looks for Edge and Chrome in the usual Windows folders', () => {
    const env = { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files\\', LOCALAPPDATA: 'C:\\Users\\A\\AppData\\Local' };
    assert.deepEqual(browserCandidates('msedge', 'win32', env), [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Users\\A\\AppData\\Local\\Microsoft\\Edge\\Application\\msedge.exe',
    ]);
    assert.equal(browserCandidates('chrome', 'win32', { ProgramFiles: 'C:\\Program Files' })[0], 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
    assert.deepEqual(browserCandidates('msedge', 'win32', {}), []);
  });

  it('opens an ordinary window on the account profile, with the address last', () => {
    const args = plainWindowArgs('C:\\xdao\\profiles\\name', 'https://x.com/home');
    assert.equal(args[0], '--user-data-dir=C:\\xdao\\profiles\\name');
    assert.equal(args.at(-1), 'https://x.com/home');
    // Nothing that attaches a program to the window or changes what the browser reports about itself.
    assert.ok(!args.some((a) => /remote-debugging|enable-automation|user-agent|disable-blink-features/.test(a)));
  });

  it('keeps a separate profile folder for each browser', () => {
    assert.equal(profileDirFor('profiles', 'name', ''), join('profiles', 'name'));
    assert.equal(profileDirFor('profiles', 'name', 'msedge'), join('profiles', 'name.msedge'));
  });
});

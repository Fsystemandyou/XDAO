/**
 * Which browser the agents use.
 *
 * By default it is the Chromium that Playwright downloads. With AGENT_BROWSER_CHANNEL
 * set to "msedge" or "chrome" it is the browser installed on the machine, and the
 * operator signs in to X in an ordinary window of that browser, opened without the
 * program attached to it. The agent later opens the same profile to read pages.
 *
 * Nothing here disguises the agent: when it reads pages the browser still reports
 * that a program drives it. If X limits the account, the agent stops.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export type BrowserChannel = '' | 'msedge' | 'chrome';

export function parseChannel(value: string | undefined): BrowserChannel {
  const v = (value ?? '').trim().toLowerCase();
  if (v === 'msedge' || v === 'edge') return 'msedge';
  if (v === 'chrome') return 'chrome';
  return '';
}

/** Usual places of the installed browser, most likely first. Pure: takes the environment as an argument. */
export function browserCandidates(
  channel: Exclude<BrowserChannel, ''>,
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
): string[] {
  if (platform === 'win32') {
    const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter((r): r is string => Boolean(r));
    const tail = channel === 'msedge' ? ['Microsoft', 'Edge', 'Application', 'msedge.exe'] : ['Google', 'Chrome', 'Application', 'chrome.exe'];
    // Build with backslashes whatever machine runs this code, so the result is the same in tests.
    return roots.map((root) => [root.replace(/[\\/]+$/, ''), ...tail].join('\\'));
  }
  if (platform === 'darwin') {
    return channel === 'msedge'
      ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  }
  return channel === 'msedge'
    ? ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/opt/microsoft/msedge/msedge']
    : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome'];
}

/** Full path of the installed browser, or null when it is in none of the usual places. */
export function findBrowser(channel: Exclude<BrowserChannel, ''>, override: string): string | null {
  if (override) return existsSync(override) ? override : null;
  return browserCandidates(channel, process.platform, process.env).find((p) => existsSync(p)) ?? null;
}

/**
 * Arguments for an ordinary window on the account's profile, with X opened in it.
 * The profile folder is the same one the agent uses afterwards.
 */
export function plainWindowArgs(profileDir: string, url: string): string[] {
  return [`--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--disable-background-mode', url];
}

/** A browser keeps a lock file in its profile while it runs; the agent cannot open the profile until it is gone. */
export function profileLockPath(profileDir: string): string {
  return join(profileDir, 'lockfile');
}

/**
 * Profile folder of an account. A profile made by one browser must not be opened by another,
 * so each browser gets its own folder: "name" for Playwright's Chromium, "name.msedge" for Edge.
 */
export function profileDirFor(profilesDir: string, handle: string, channel: BrowserChannel): string {
  return join(profilesDir, channel ? `${handle}.${channel}` : handle);
}

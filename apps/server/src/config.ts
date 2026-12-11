import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** Repository root: apps/server/src -> three levels up. */
export const repoRoot = resolve(here, '../../..');

const envFile = resolve(repoRoot, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Не задана переменная ${name}. Скопируйте .env.example в .env и заполните её.`);
  }
  return value;
}

export const config = {
  databaseUrl: required('DATABASE_URL'),
  port: Number(process.env.PORT ?? 8080),
  host: process.env.HOST ?? '127.0.0.1',
  defaultNiche: process.env.DEFAULT_NICHE ?? 'stories',
  /** Shared password for the panel. Required when HOST lets other machines in. */
  panelPassword: process.env.PANEL_PASSWORD ?? '',
  /** Set to 1 when the server sits behind a reverse proxy (Caddy) that adds HTTPS. */
  trustProxy: process.env.TRUST_PROXY === '1',
  migrationsDir: resolve(here, '../migrations'),
  panelDist: resolve(repoRoot, 'apps/panel/dist'),

  /** One browser profile per collector account lives here. Holds live sessions: never commit or share. */
  profilesDir: resolve(repoRoot, process.env.PROFILES_DIR ?? 'profiles'),
  /** Agents run without a window by default; a Windows service has no desktop to show one on. */
  agentHeadless: (process.env.AGENT_HEADLESS ?? '1') !== '0',
  /** Pause between two tasks of one agent, seconds. */
  agentTaskPauseSeconds: Number(process.env.AGENT_TASK_PAUSE_SECONDS ?? 20),
  /** How many screens an agent scrolls when it reads a source. */
  agentScrollScreens: Number(process.env.AGENT_SCROLL_SCREENS ?? 5),
};

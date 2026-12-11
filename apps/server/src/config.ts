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
  migrationsDir: resolve(here, '../migrations'),
  panelDist: resolve(repoRoot, 'apps/panel/dist'),
};

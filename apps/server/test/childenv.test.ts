import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { modelEnv, toolEnv } from '../src/childenv';

const env = {
  PATH: 'C:\\Windows',
  TEMP: 'C:\\Temp',
  USERPROFILE: 'C:\\Users\\x',
  YTDLP_COMMAND: 'yt-dlp',
  LLM_ORDER: 'claude',
  DATABASE_URL: 'postgres://u:p@localhost/db',
  PANEL_PASSWORD: 'long-enough-pass',
  BACKUP_GIT_URL: 'https://token@github.com/a/b.git',
  PGPASSWORD: 'p',
  YOUTUBE_API_KEY: 'k',
  GITHUB_TOKEN: 't',
  ANTHROPIC_API_KEY: 'a',
  GEMINI_API_KEY: 'g',
};

describe('what a started program is given', () => {
  it('a downloader or a video tool gets no secret at all', () => {
    assert.deepEqual(Object.keys(toolEnv(env)).sort(), ['LLM_ORDER', 'PATH', 'TEMP', 'USERPROFILE', 'YTDLP_COMMAND']);
  });

  it('the tool of a model keeps its own sign-in and gets nothing of the panel', () => {
    assert.deepEqual(Object.keys(modelEnv(env)).sort(), ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'LLM_ORDER', 'PATH', 'TEMP', 'USERPROFILE', 'YTDLP_COMMAND']);
  });
});

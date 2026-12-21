import { fileURLToPath } from 'node:url';

// Loaded before the tests. They need no database: a made-up address lets them run on a fresh copy
// without .env, and where there is one it keeps them away from the real data.
process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
// The tests must not read the rest the running dispatcher has taken from YouTube, nor leave it one of their own.
process.env.XDAO_YOUTUBE_REST_FILE = fileURLToPath(new URL('../node_modules/.cache-xdao-youtube-rest.test.txt', import.meta.url));
// Nor the owner's YouTube sign-in: a test that wants a cookies file makes its own.
process.env.YOUTUBE_COOKIES_FILE = fileURLToPath(new URL('../node_modules/.cache-xdao-youtube-cookies.test.txt', import.meta.url));

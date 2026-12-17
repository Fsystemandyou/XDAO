// Loaded before the tests. They need no database: a made-up address lets them run on a fresh copy
// without .env, and where there is one it keeps them away from the real data.
process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';

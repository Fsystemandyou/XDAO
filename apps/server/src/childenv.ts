/**
 * The environment a helper program is started with. The panel's own secrets come from .env into
 * the environment of this process, and every program it starts would inherit them: a downloader, a video
 * tool or a model that reads pages from the web has no use for the password of the panel or of the database.
 */

/** Settings that open something: the database, the panel, somebody's account. */
const SECRET = /PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|DATABASE_URL|BACKUP_GIT_URL|COOKIE|^PG[A-Z]+$/i;
/** What a model's own command-line tool signs in with, when its owner chose to keep it in the environment. */
const MODEL_OWN = /^(ANTHROPIC|CLAUDE|GEMINI|GOOGLE)_/i;

/** For downloaders and video tools: everything but the secrets. */
export function toolEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !SECRET.test(name)));
}

/** For the command-line tools of the models: the same, but their own sign-in stays. */
export function modelEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => MODEL_OWN.test(name) || !SECRET.test(name)));
}

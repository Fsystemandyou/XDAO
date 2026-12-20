/**
 * The one place the rest of the server calls a model from.
 *
 * LLM_MODE=subscription (default): official command-line tools signed in with
 *   ordinary accounts. Gemini through Antigravity CLI first, Claude Code second
 *   when Gemini's quota runs out. No API keys.
 * LLM_MODE=api: Gemini REST API with GEMINI_API_KEY.
 */
import { currentThread } from './account';
import { noteAnswer, noteFailure } from './blame';
import { PURPOSE_NAMES } from './purposes';
import { pool } from '../db';
import { ProviderChain, type ChainEvent } from './chain';
import { QuotaError, runCli, type Usage } from './cli';
import { cliProviders, env, llmMode, visionProviderConfig } from './providers';
import { geminiConfigured, generateJson as geminiApiJson } from './gemini';

export { QuotaError } from './cli';
export { llmMode } from './providers';

/** Names of the calls as they appear in the dispatcher window. */
function logEvent(purpose: string) {
  const threadId = currentThread();
  return (event: ChainEvent) => {
    // One line per call in the window of whoever made it, so a slow or failing tool is visible at once.
    if (event.status === 'ok') noteAnswer(event.provider);
    else if (event.status === 'error') noteFailure(purpose, event.provider);
    const outcome = event.status === 'ok' ? 'ответил' : event.status === 'quota' ? 'лимит исчерпан' : 'не ответил';
    const why = event.status === 'ok' ? '' : `: ${(event.error ?? '').replace(/\s+/g, ' ').slice(0, 220)}`;
    console.log(
      `${new Date().toISOString()} [ии] ${PURPOSE_NAMES[purpose] ?? purpose} · ${event.provider} · ${outcome} за ${Math.round(event.ms / 1000)} с${why}`,
    );
    void pool
      .query(`insert into llm_calls (provider, model, purpose, status, error, input_tokens, output_tokens, cost_usd, thread_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [
        event.provider,
        event.usage?.model ?? 'subscription',
        purpose,
        event.status,
        event.error?.slice(0, 500) ?? null,
        event.usage?.inputTokens ?? null,
        event.usage?.outputTokens ?? null,
        event.usage?.costUsd ?? null,
        threadId,
      ])
      .catch(() => undefined); // Bookkeeping must never break the call itself.
  };
}

// One chain for the whole process, so a provider that ran out of quota stays rested across calls.
// Every call says itself what it was for: several run at once.
const fallbackOnError = env('LLM_FALLBACK_ON_ERROR', '0') === '1';
// The three chains call the same tool, so what one of them learns about its quota holds for all.
const resting = new Map<string, number>();
const chain = new ProviderChain(
  cliProviders(),
  Number(env('LLM_QUOTA_COOLDOWN_MINUTES', '30')) * 60_000,
  logEvent('unknown'),
  Date.now,
  fallbackOnError,
  resting,
);

// The plot of the source post and the posts themselves go to a stronger model, see providers.ts.
const STRONGER = new Set(['plot_analysis', 'hero_leads', 'hero_check', 'post_text', 'post_check', 'post_edit', 'post_causes', 'post_better']);
const plotChain = new ProviderChain(
  cliProviders('plot'),
  Number(env('LLM_QUOTA_COOLDOWN_MINUTES', '30')) * 60_000,
  (event) => logEvent('plot_analysis')(event),
  Date.now,
  fallbackOnError,
  resting,
);

export function llmConfigured(): boolean {
  return llmMode() === 'api' ? geminiConfigured() : chain.configured;
}

export function llmDescription(): string {
  if (llmMode() === 'api') return geminiConfigured() ? 'ключ API Gemini' : 'режим API, но GEMINI_API_KEY не задан';
  return `подписка, порядок: ${env('LLM_ORDER', 'gemini,claude')}`;
}

// The tools are agents with more abilities than this work needs. In headless mode a shell
// command or a file write is refused, and Antigravity then ends the run with no answer at all,
// so the prompt says plainly what may be used. Nothing here grants an ability: the limits
// themselves are set by how the tools are started.
const NO_TOOLS =
  'Work only from the text above. Do not use any tools: no web search, no shell commands, no reading or writing files.';
const WEB_ONLY =
  'You may search the web and open web pages; use nothing else. Do not run shell commands and do not read or write files: they are unavailable here, and attempting one ends the run with no answer. Compose the answer yourself, without scripts.';

/** A call through the key, noted like the calls of the tools are: who answered, and who failed what. */
async function viaApi(purpose: string, call: () => Promise<string>): Promise<string> {
  try {
    const text = await call();
    noteAnswer('gemini-api');
    return text;
  } catch (err) {
    if (!(err instanceof QuotaError)) noteFailure(purpose, 'gemini-api');
    throw err;
  }
}

/**
 * Asks for a JSON answer described by `schema`. Returns the raw answer text and
 * who answered; the caller validates the content.
 */
export async function generateJson(
  prompt: string,
  schema: Record<string, unknown>,
  purpose: string,
): Promise<{ text: string; provider: string }> {
  if (llmMode() === 'api') {
    return { text: await viaApi(purpose, () => geminiApiJson(prompt, schema, purpose)), provider: 'gemini-api' };
  }
  // Command-line tools cannot be given a schema, so it goes into the prompt.
  const full = `${prompt}

${NO_TOOLS}

Answer with one JSON value and nothing else: no explanations, no code fence. It must match this JSON Schema:
${JSON.stringify(schema)}`;
  return (STRONGER.has(purpose) ? plotChain : chain).generate(full, logEvent(purpose));
}

// The hero search uses its own command lines (web access allowed) and its own quota bookkeeping.
const searchChain = new ProviderChain(
  cliProviders('search'),
  Number(env('LLM_QUOTA_COOLDOWN_MINUTES', '30')) * 60_000,
  (event) => logEvent('hero_search')(event),
  Date.now,
  fallbackOnError,
  resting,
);

/** Like generateJson, but the model is allowed to search the web. Several calls may run at once. */
export async function generateSearchJson(prompt: string, schema: Record<string, unknown>, purpose = 'hero_search'): Promise<{ text: string; provider: string }> {
  if (llmMode() === 'api') {
    return { text: await viaApi(purpose, () => geminiApiJson(prompt, schema, purpose, true)), provider: 'gemini-api' };
  }
  const full = `${prompt}

${WEB_ONLY}

Answer with one JSON value and nothing else: no explanations, no code fence. It must match this JSON Schema:
${JSON.stringify(schema)}`;
  return searchChain.generate(full, logEvent(purpose));
}

/** A restart does not bring a quota back: the last refusals are read from the log of calls. */
export async function recallQuotas(): Promise<void> {
  const { rows } = await pool.query<{ provider: string; error: string | null; created_at: Date }>(
    `select distinct on (provider) provider, error, created_at from llm_calls
      where status = 'quota' and created_at > now() - interval '6 hours'
        and not exists (select 1 from llm_calls later where later.provider = llm_calls.provider and later.status = 'ok' and later.created_at > llm_calls.created_at)
      order by provider, created_at desc`,
  );
  for (const r of rows) for (const c of [chain, plotChain, searchChain]) c.recall(r.provider, r.error ?? '', r.created_at.getTime());
}

const vision = visionProviderConfig();
/** For the first look through a whole video, which only says where to look closer. */
const glance = visionProviderConfig(true);

/** Whether anybody can look at pictures here. */
export const visionConfigured = () => vision !== null;

/** Like generateJson, but about pictures (JPEG), which travel inside the message. `isGlance` asks the small model. */
export async function generateVisionJson(prompt: string, images: Buffer[], schema: Record<string, unknown>, isGlance = false): Promise<{ text: string; provider: string }> {
  const who = isGlance ? glance : vision;
  if (!who) throw new Error('Смотреть кадры некому: в LLM_ORDER нет claude.');
  const full = `${prompt}

Answer with one JSON value and nothing else: no explanations, no code fence. It must match this JSON Schema:
${JSON.stringify(schema)}`;
  const started = Date.now();
  let usage: Usage | undefined;
  try {
    const text = await runCli(who, full, images, (u) => (usage = u));
    logEvent(isGlance ? 'clip_glance' : 'clip_look')({ provider: who.name, status: 'ok', ms: Date.now() - started, usage });
    return { text, provider: who.name };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logEvent(isGlance ? 'clip_glance' : 'clip_look')({ provider: who.name, status: err instanceof QuotaError ? 'quota' : 'error', error, ms: Date.now() - started, usage });
    throw err;
  }
}

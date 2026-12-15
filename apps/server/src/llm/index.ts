/**
 * The one place the rest of the server calls a model from.
 *
 * LLM_MODE=subscription (default): official command-line tools signed in with
 *   ordinary accounts. Gemini through Antigravity CLI first, Claude Code second
 *   when Gemini's quota runs out. No API keys.
 * LLM_MODE=api: Gemini REST API with GEMINI_API_KEY.
 */
import { pool } from '../db';
import { ProviderChain, type ChainEvent } from './chain';
import { cliProviders, env, llmMode } from './providers';
import { geminiConfigured, generateJson as geminiApiJson } from './gemini';

export { QuotaError } from './cli';
export { llmMode } from './providers';

/** Names of the calls as they appear in the dispatcher window. */
const PURPOSE_NAMES: Record<string, string> = {
  label_posts: 'разметка постов',
  plot_analysis: 'разбор сюжета',
  hero_search: 'поиск героев',
  video_queries: 'запросы для YouTube',
  video_pick: 'выбор роликов',
  clip_moment: 'момент в клипе',
  x_same_story: 'та же история в X',
  post_text: 'текст поста',
};

function logEvent(purpose: string) {
  return (event: ChainEvent) => {
    // One line per call in the window of whoever made it, so a slow or failing tool is visible at once.
    const outcome = event.status === 'ok' ? 'ответил' : event.status === 'quota' ? 'лимит исчерпан' : 'не ответил';
    const why = event.status === 'ok' ? '' : `: ${(event.error ?? '').replace(/\s+/g, ' ').slice(0, 220)}`;
    console.log(
      `${new Date().toISOString()} [ии] ${PURPOSE_NAMES[purpose] ?? purpose} · ${event.provider} · ${outcome} за ${Math.round(event.ms / 1000)} с${why}`,
    );
    void pool
      .query(`insert into llm_calls (provider, model, purpose, status, error) values ($1, $2, $3, $4, $5)`, [
        event.provider,
        'subscription',
        purpose,
        event.status,
        event.error?.slice(0, 500) ?? null,
      ])
      .catch(() => undefined); // Bookkeeping must never break the call itself.
  };
}

// One chain for the whole process, so a provider that ran out of quota stays rested across calls.
let currentPurpose = 'unknown';
const fallbackOnError = env('LLM_FALLBACK_ON_ERROR', '0') === '1';
const chain = new ProviderChain(
  cliProviders(),
  Number(env('LLM_QUOTA_COOLDOWN_MINUTES', '30')) * 60_000,
  (event) => logEvent(currentPurpose)(event),
  Date.now,
  fallbackOnError,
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
    return { text: await geminiApiJson(prompt, schema, purpose), provider: 'gemini-api' };
  }
  // Command-line tools cannot be given a schema, so it goes into the prompt.
  const full = `${prompt}

${NO_TOOLS}

Answer with one JSON value and nothing else: no explanations, no code fence. It must match this JSON Schema:
${JSON.stringify(schema)}`;
  currentPurpose = purpose;
  return chain.generate(full);
}

// The hero search uses its own command lines (web access allowed) and its own quota bookkeeping.
const searchChain = new ProviderChain(
  cliProviders(true),
  Number(env('LLM_QUOTA_COOLDOWN_MINUTES', '30')) * 60_000,
  (event) => logEvent('hero_search')(event),
  Date.now,
  fallbackOnError,
);

/** Like generateJson, but the model is allowed to search the web. Several calls may run at once. */
export async function generateSearchJson(prompt: string, schema: Record<string, unknown>): Promise<{ text: string; provider: string }> {
  if (llmMode() === 'api') {
    return { text: await geminiApiJson(prompt, schema, 'hero_search', true), provider: 'gemini-api' };
  }
  const full = `${prompt}

${WEB_ONLY}

Answer with one JSON value and nothing else: no explanations, no code fence. It must match this JSON Schema:
${JSON.stringify(schema)}`;
  return searchChain.generate(full);
}

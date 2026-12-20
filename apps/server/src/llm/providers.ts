/**
 * Which command-line tools are used and in what order. Kept free of database
 * imports so the connection check (npm run llm:check) can run before the database exists.
 */
import type { Provider } from './chain';
import { runCli, type CliProvider } from './cli';

export const env = (name: string, fallback: string) => process.env[name]?.trim() || fallback;

export const llmMode = (): 'subscription' | 'api' => (env('LLM_MODE', 'subscription') === 'api' ? 'api' : 'subscription');

// agy reads prompts from standard input as JSON lines and prints events; the built-in
// search_web tool is on by default, so the same command serves the hero search.
const DEFAULT_GEMINI_CLI = 'agy --input-format stream-json --output-format stream-json';
// Claude Code started without --model uses the account's default, the largest model, which this
// work does not need and which spends the subscription's limit fastest. Labels and short texts go
// to the small model; the hero search, where real people and real links must be right, to the middle
// one. So does the plot of the source post: it is one call per thread and the whole search follows
// from it, and the small model blurred it (a thread about one thing then looked for another). Flags as in Claude Code's CLI reference, December 2026.
// Every call carries the descriptions of the tools it may use and of all connected servers: 45 thousand
// tokens against 4 without them (measured December 2026). They are of no use here, so they are left out,
// and the model then has nothing to run a command with.
const NOTHING_EXTRA = '--tools "" --strict-mcp-config';
const DEFAULT_CLAUDE_CLI = `claude -p --output-format json --model haiku --effort medium ${NOTHING_EXTRA}`;
const DEFAULT_CLAUDE_PLOT_CLI = `claude -p --output-format json --model sonnet --effort medium ${NOTHING_EXTRA}`;
// For the hero search the tools must be allowed to use the web. The small model was tried here on
// 17.12.2026: it opens more pages, so a search costs nearly the same ($0.23 against $0.26), with heroes no better.
const DEFAULT_CLAUDE_SEARCH_CLI = 'claude -p --output-format json --model sonnet --effort medium --tools "WebSearch,WebFetch" --allowedTools "WebSearch,WebFetch" --strict-mcp-config';

// Looking at frames of a video. The pictures come inside the message, so every built-in tool is
// switched off (--tools "") and no outside server is connected: the model can only look and answer.
const DEFAULT_CLAUDE_VISION_CLI =
  'claude -p --input-format stream-json --output-format stream-json --verbose --model sonnet --effort medium --tools "" --strict-mcp-config';
// The first look through the whole video only says where to look closer. On 17.12.2026 the small model
// found 7 events of 7 and saw none where there was none, exactly like the big one, for a fraction of the price.
const DEFAULT_CLAUDE_GLANCE_CLI = DEFAULT_CLAUDE_VISION_CLI.replace('--model sonnet', '--model haiku');

function promptMode(value: string): CliProvider['promptVia'] {
  return value === 'file' || value === 'stdin' || value === 'stream-json' ? value : 'stdin';
}

/** What a call is for: each job has its own command line. */
export type LlmJob = 'small' | 'plot' | 'search';

function claudeCommand(job: LlmJob): string {
  if (job === 'search') return env('CLAUDE_CLI_SEARCH_COMMAND', DEFAULT_CLAUDE_SEARCH_CLI);
  // Somebody who set a command of their own (another path, other flags) gets it here as well.
  if (job === 'plot') return env('CLAUDE_CLI_PLOT_COMMAND', env('CLAUDE_CLI_COMMAND', DEFAULT_CLAUDE_PLOT_CLI));
  return env('CLAUDE_CLI_COMMAND', DEFAULT_CLAUDE_CLI);
}

/** A mistyped number must not become "no time at all": every call would be cut off the moment it starts. */
const seconds = (name: string, usual: number): number => {
  const given = Number(env(name, String(usual)));
  return Number.isFinite(given) && given >= 5 ? given : usual;
};

export function cliProviderConfigs(job: LlmJob = 'small'): CliProvider[] {
  const search = job === 'search';
  const timeoutMs = (search ? seconds('LLM_SEARCH_TIMEOUT_SECONDS', 420) : seconds('LLM_CLI_TIMEOUT_SECONDS', 180)) * 1000;
  const known: Record<string, CliProvider> = {
    gemini: {
      name: 'gemini-cli',
      command: search ? env('GEMINI_CLI_SEARCH_COMMAND', env('GEMINI_CLI_COMMAND', DEFAULT_GEMINI_CLI)) : env('GEMINI_CLI_COMMAND', DEFAULT_GEMINI_CLI),
      promptVia: promptMode(env('GEMINI_CLI_PROMPT', 'stream-json')),
      timeoutMs,
    },
    claude: {
      name: 'claude-cli',
      command: claudeCommand(job),
      promptVia: promptMode(env('CLAUDE_CLI_PROMPT', 'stdin')),
      timeoutMs,
    },
  };
  return env(search ? 'LLM_SEARCH_ORDER' : 'LLM_ORDER', env('LLM_ORDER', 'gemini,claude'))
    .split(',')
    .map((key) => known[key.trim().toLowerCase()])
    .filter((p): p is CliProvider => Boolean(p));
}

/**
 * Who looks at pictures. Only Claude Code for now: how agy takes pictures has not been checked.
 * Null when LLM_ORDER leaves Claude out: its subscription is then not touched for this either,
 * and clips are chosen by subtitles alone.
 */
export function visionProviderConfig(glance = false): CliProvider | null {
  const allowed = env('LLM_ORDER', 'gemini,claude').split(',').some((key) => key.trim().toLowerCase() === 'claude');
  if (llmMode() === 'api' || !allowed) return null;
  return {
    name: 'claude-cli',
    command: glance ? env('CLAUDE_CLI_GLANCE_COMMAND', DEFAULT_CLAUDE_GLANCE_CLI) : env('CLAUDE_CLI_VISION_COMMAND', DEFAULT_CLAUDE_VISION_CLI),
    promptVia: 'claude-message',
    timeoutMs: seconds('LLM_CLI_TIMEOUT_SECONDS', 180) * 1000,
  };
}

export function cliProviders(job: LlmJob = 'small'): Provider[] {
  return cliProviderConfigs(job).map((p) => ({ name: p.name, quotaKey: p.command, generate: (prompt, onUsage) => runCli(p, prompt, [], onUsage) }));
}

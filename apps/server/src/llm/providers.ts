/**
 * Which command-line tools are used and in what order. Kept free of database
 * imports so the connection check (npm run llm:check) can run before the database exists.
 */
import type { Provider } from './chain';
import { runCli, type CliProvider } from './cli';

export const env = (name: string, fallback: string) => process.env[name]?.trim() || fallback;

export const llmMode = (): 'subscription' | 'api' => (env('LLM_MODE', 'subscription') === 'api' ? 'api' : 'subscription');

const DEFAULT_GEMINI_CLI =
  'agy -p "Read the file prompt.md in the current folder and follow it exactly. Reply with the final answer only, no commentary."';
const DEFAULT_CLAUDE_CLI = 'claude -p --output-format json';
// For the hero search the tools must be allowed to use the web.
const DEFAULT_CLAUDE_SEARCH_CLI = 'claude -p --output-format json --allowedTools "WebSearch,WebFetch"';

export function cliProviderConfigs(search = false): CliProvider[] {
  const timeoutMs = Number(search ? env('LLM_SEARCH_TIMEOUT_SECONDS', '420') : env('LLM_CLI_TIMEOUT_SECONDS', '180')) * 1000;
  const known: Record<string, CliProvider> = {
    gemini: {
      name: 'gemini-cli',
      command: search ? env('GEMINI_CLI_SEARCH_COMMAND', env('GEMINI_CLI_COMMAND', DEFAULT_GEMINI_CLI)) : env('GEMINI_CLI_COMMAND', DEFAULT_GEMINI_CLI),
      promptVia: env('GEMINI_CLI_PROMPT', 'file') === 'stdin' ? 'stdin' : 'file',
      timeoutMs,
    },
    claude: {
      name: 'claude-cli',
      command: search ? env('CLAUDE_CLI_SEARCH_COMMAND', DEFAULT_CLAUDE_SEARCH_CLI) : env('CLAUDE_CLI_COMMAND', DEFAULT_CLAUDE_CLI),
      promptVia: env('CLAUDE_CLI_PROMPT', 'stdin') === 'file' ? 'file' : 'stdin',
      timeoutMs,
    },
  };
  return env(search ? 'LLM_SEARCH_ORDER' : 'LLM_ORDER', env('LLM_ORDER', 'gemini,claude'))
    .split(',')
    .map((key) => known[key.trim().toLowerCase()])
    .filter((p): p is CliProvider => Boolean(p));
}

export function cliProviders(search = false): Provider[] {
  return cliProviderConfigs(search).map((p) => ({ name: p.name, generate: (prompt: string) => runCli(p, prompt) }));
}

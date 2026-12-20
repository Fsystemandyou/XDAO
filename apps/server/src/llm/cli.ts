/**
 * Calls a model through its official command-line tool (Antigravity CLI `agy`,
 * Claude Code `claude`). These tools sign in with an ordinary account and spend
 * the subscription's quota, so no API key is needed.
 *
 * Nothing from a post ever goes onto the command line: the prompt travels
 * through standard input or through a file in a private temporary folder.
 *
 * Checked against the tools' documentation in December 2026:
 *   agy --input-format stream-json --output-format stream-json
 *     reads one JSON line per prompt from standard input and prints events,
 *     the last of which ("result") carries the answer;
 *   claude -p --output-format json
 *     reads the prompt from standard input and prints one JSON envelope;
 *   claude -p --input-format stream-json --output-format stream-json --verbose
 *     reads one message with pictures inside it, so the tool needs no right to open files.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelEnv } from '../childenv';
import { killTree } from '../killtree';

export interface CliProvider {
  /** Shown in logs and stored in llm_calls. */
  name: string;
  /** Full command line, set by the operator in .env. */
  command: string;
  /**
   * "stdin": the prompt is piped to the command as plain text.
   * "stream-json": the prompt is piped as one JSON line, the way agy expects it.
   * "file": the prompt is saved as prompt.md in the working folder and the
   * command line tells the tool to read that file.
   * "claude-message": the prompt and the pictures are piped as one JSON line, the way Claude Code expects it.
   */
  promptVia: 'stdin' | 'file' | 'stream-json' | 'claude-message';
  timeoutMs: number;
}

/** What one call took, as the tool itself reports it. */
export interface Usage {
  model: string | null;
  /** All that went in, cached parts included. */
  inputTokens: number;
  outputTokens: number;
  /** At API prices; a subscription is not billed this way, but its limit is spent in step with it. */
  costUsd: number | null;
}

/** The subscription's quota or rate limit is used up. */
export class QuotaError extends Error {}

/**
 * Words a tool says when the subscription has no more to give. The last three are Claude's own ("You've hit your
 * session limit", "You've hit your limit", "You're out of usage credits", "…monthly spend limit"): taken for an
 * ordinary failure, they would count as attempts against the posts and leave them unlabelled for good.
 */
const QUOTA_SIGNS = /quota|rate.?limit|usage limit|limit reached|limit exceeded|resource.?exhausted|too many requests|\b429\b|try again (in|later)|hit your (\w+ ){0,3}limit|out of (extra )?usage|spend limit/i;

/** True when a tool's words mean "the limit is used up", not "this question failed". */
export const saysQuota = (words: string): boolean => QUOTA_SIGNS.test(words);

type Unwrapped = { text: string; failed: boolean };

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * One envelope of either tool.
 *   Claude Code: {"type":"result","is_error":false,"result":"..."}
 *   agy:         {"status":"SUCCESS","response":"...","error":...}
 */
function readEnvelope(envelope: Record<string, unknown>): Unwrapped | null {
  const inner = typeof envelope.result === 'string' ? envelope.result : typeof envelope.response === 'string' ? envelope.response : null;
  const failed =
    envelope.is_error === true ||
    (typeof envelope.status === 'string' && envelope.status !== 'SUCCESS') ||
    (envelope.error !== undefined && envelope.error !== null && envelope.error !== '');
  if (inner !== null) return { text: inner.trim(), failed };
  if (!failed) return null;
  const error = typeof envelope.error === 'string' ? envelope.error : JSON.stringify(envelope.error ?? envelope.status);
  return { text: error, failed: true };
}

/**
 * An event stream: one JSON object per line, the answer in the last "result" event.
 * agy names its events in "event"; Claude Code in "type", with the envelope in the line itself.
 */
function readEventStream(output: string): Unwrapped | null {
  const lines = output.split('\n').map((l) => l.trim()).filter(Boolean);
  let isStream = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    let event: Record<string, unknown> | null = null;
    try {
      event = asObject(JSON.parse(lines[i]!));
    } catch {
      continue;
    }
    if (!event) continue;
    if (lines.length > 1 && typeof event.type === 'string' && event.event === undefined) {
      if (event.type === 'system' || event.type === 'assistant') isStream = true;
      if (event.type === 'result') return readEnvelope(event) ?? { text: '', failed: true };
      continue;
    }
    if (typeof event.event !== 'string') continue;
    isStream = true;
    if (event.event !== 'result') continue;
    return readEnvelope(asObject(event.result) ?? event) ?? { text: '', failed: true };
  }
  // Events were printed but the run ended before its result: that is a failure, not an answer.
  return isStream ? { text: '', failed: true } : null;
}

/** Command-line tools wrap the answer in their own JSON; take the text out of it. */
export function unwrapCliOutput(stdout: string): Unwrapped {
  const trimmed = stdout.trim();
  const fromStream = readEventStream(trimmed);
  if (fromStream) return fromStream;
  if (trimmed.startsWith('{')) {
    try {
      const envelope = asObject(JSON.parse(trimmed));
      const read = envelope ? readEnvelope(envelope) : null;
      if (read) return read;
    } catch {
      // Not an envelope: the answer itself starts with "{".
    }
  }
  return { text: trimmed, failed: false };
}

/** Claude Code ends its output with an envelope that says what the call took. Other tools do not: null. */
export function readUsage(stdout: string): Usage | null {
  const last = stdout.trim().split('\n').pop()?.trim() ?? '';
  let envelope: Record<string, unknown> | null = null;
  try {
    envelope = asObject(JSON.parse(last));
  } catch {
    return null;
  }
  const usage = asObject(envelope?.usage);
  if (!envelope || !usage) return null;
  const count = (key: string) => (typeof usage[key] === 'number' ? (usage[key] as number) : 0);
  // A call may also use a small helper model; the one that cost most is the one that answered.
  const models = Object.entries(asObject(envelope.modelUsage) ?? {}).sort((a, b) => Number(asObject(b[1])?.costUSD ?? 0) - Number(asObject(a[1])?.costUSD ?? 0));
  return {
    model: models[0]?.[0] ?? null,
    inputTokens: count('input_tokens') + count('cache_creation_input_tokens') + count('cache_read_input_tokens'),
    outputTokens: count('output_tokens'),
    costUsd: typeof envelope.total_cost_usd === 'number' ? envelope.total_cost_usd : null,
  };
}

/** What is written to the tool's standard input. `images` are JPEG files; only "claude-message" can carry them. */
export function stdinFor(promptVia: CliProvider['promptVia'], prompt: string, images: Buffer[] = []): string {
  if (promptVia === 'claude-message') {
    const content = [
      ...images.map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: data.toString('base64') } })),
      { type: 'text', text: prompt },
    ];
    return `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`;
  }
  if (promptVia === 'stdin') return prompt;
  if (promptVia === 'stream-json') return `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`;
  return '';
}

export async function runCli(provider: CliProvider, prompt: string, images: Buffer[] = [], onUsage: (usage: Usage) => void = () => undefined): Promise<string> {
  if (images.length > 0 && provider.promptVia !== 'claude-message') throw new Error(`${provider.name}: этому способу вызова нельзя передать картинки.`);
  const workDir = await mkdtemp(join(tmpdir(), 'xdao-llm-'));
  try {
    if (provider.promptVia === 'file') await writeFile(join(workDir, 'prompt.md'), prompt, 'utf8');

    const { code, stdout, stderr, timedOut } = await new Promise<{
      code: number | null;
      stdout: string;
      stderr: string;
      timedOut: boolean;
    }>((resolve, reject) => {
      // The command line comes from .env, never from collected content. A shell is needed
      // on Windows, where these tools are installed as .cmd launchers.
      const child = spawn(provider.command, { cwd: workDir, shell: true, windowsHide: true, env: modelEnv() });
      let out = '';
      let err = '';
      let timedOut = false;
      // A tool that could not be stopped must not hold the dispatcher for ever: with it wait the feed, the threads
      // and the copies of the database. Fifteen seconds after the stop the call is given up on, tool or no tool.
      let lastWord: NodeJS.Timeout | undefined;
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
        lastWord = setTimeout(() => resolve({ code: null, stdout: out, stderr: err, timedOut }), 15_000);
      }, provider.timeoutMs);

      child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => (err += chunk));
      child.on('error', (e) => {
        clearTimeout(timer);
        clearTimeout(lastWord);
        reject(e);
      });
      child.on('close', (exitCode) => {
        clearTimeout(timer);
        clearTimeout(lastWord);
        resolve({ code: exitCode, stdout: out, stderr: err, timedOut });
      });

      // A tool that does not read standard input closes it early; that is not an error.
      child.stdin.on('error', () => undefined);
      child.stdin.end(stdinFor(provider.promptVia, prompt, images));
    });

    if (timedOut) throw new Error(`${provider.name}: нет ответа за ${Math.round(provider.timeoutMs / 1000)} с.`);

    const usage = readUsage(stdout);
    if (usage) onUsage(usage);
    const { text, failed } = unwrapCliOutput(stdout);
    if (code !== 0 || failed || !text) {
      const detail = (stderr.trim() || text || stdout.trim()).slice(0, 400);
      // Look for quota words only in what the tool itself says (its error stream and its own
      // error text). The event stream also carries pages the model read on the web, and a page
      // that mentions "rate limit" must not put the tool to rest for half an hour.
      if (QUOTA_SIGNS.test(`${stderr}\n${failed ? text : ''}`)) throw new QuotaError(`${provider.name}: лимит подписки исчерпан. ${detail}`);
      throw new Error(`${provider.name}: команда завершилась с ошибкой${code === null ? '' : ` (код ${code})`}. ${detail || 'Вывода нет.'}`);
    }
    return text;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

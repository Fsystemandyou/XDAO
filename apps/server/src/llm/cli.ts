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
 *     reads the prompt from standard input and prints one JSON envelope.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
   */
  promptVia: 'stdin' | 'file' | 'stream-json';
  timeoutMs: number;
}

/** The subscription's quota or rate limit is used up. */
export class QuotaError extends Error {}

const QUOTA_SIGNS = /quota|rate.?limit|usage limit|limit reached|limit exceeded|resource.?exhausted|too many requests|\b429\b|try again (in|later)/i;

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

/** agy's event stream: one JSON object per line, the answer in the last "result" event. */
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
    if (!event || typeof event.event !== 'string') continue;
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

/** What is written to the tool's standard input. */
export function stdinFor(promptVia: CliProvider['promptVia'], prompt: string): string {
  if (promptVia === 'stdin') return prompt;
  if (promptVia === 'stream-json') return `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`;
  return '';
}

export async function runCli(provider: CliProvider, prompt: string): Promise<string> {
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
      const child = spawn(provider.command, { cwd: workDir, shell: true, windowsHide: true });
      let out = '';
      let err = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        // On Windows the tool runs under a shell: end the whole process tree, not just the shell.
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => undefined);
        } else {
          child.kill();
        }
      }, provider.timeoutMs);

      child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => (err += chunk));
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (exitCode) => {
        clearTimeout(timer);
        resolve({ code: exitCode, stdout: out, stderr: err, timedOut });
      });

      // A tool that does not read standard input closes it early; that is not an error.
      child.stdin.on('error', () => undefined);
      child.stdin.end(stdinFor(provider.promptVia, prompt));
    });

    if (timedOut) throw new Error(`${provider.name}: нет ответа за ${Math.round(provider.timeoutMs / 1000)} с.`);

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

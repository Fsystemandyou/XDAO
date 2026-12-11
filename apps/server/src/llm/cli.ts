/**
 * Calls a model through its official command-line tool (Antigravity CLI `agy`,
 * Claude Code `claude`). These tools sign in with an ordinary account and spend
 * the subscription's quota, so no API key is needed.
 *
 * Nothing from a post ever goes onto the command line: the prompt travels
 * through standard input or through a file in a private temporary folder.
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
   * "stdin": the prompt is piped to the command.
   * "file": the prompt is saved as prompt.md in the working folder and the
   * command line tells the tool to read that file.
   */
  promptVia: 'stdin' | 'file';
  timeoutMs: number;
}

/** The subscription's quota or rate limit is used up. */
export class QuotaError extends Error {}

const QUOTA_SIGNS = /quota|rate.?limit|usage limit|limit reached|limit exceeded|resource.?exhausted|too many requests|\b429\b|try again (in|later)/i;

/** Command-line tools wrap the answer in their own JSON envelope; take the text out of it. */
export function unwrapCliOutput(stdout: string): { text: string; failed: boolean } {
  const trimmed = stdout.trim();
  if (trimmed.startsWith('{')) {
    try {
      const envelope = JSON.parse(trimmed) as Record<string, unknown>;
      // Claude Code: {"type":"result","is_error":false,"result":"..."}; Gemini-style: {"response":"..."}
      const inner = typeof envelope.result === 'string' ? envelope.result : typeof envelope.response === 'string' ? envelope.response : null;
      if (inner !== null) return { text: inner.trim(), failed: envelope.is_error === true };
    } catch {
      // Not an envelope: the answer itself starts with "{".
    }
  }
  return { text: trimmed, failed: false };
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
      child.stdin.end(provider.promptVia === 'stdin' ? prompt : '');
    });

    if (timedOut) throw new Error(`${provider.name}: нет ответа за ${Math.round(provider.timeoutMs / 1000)} с.`);

    const { text, failed } = unwrapCliOutput(stdout);
    if (code !== 0 || failed || !text) {
      const detail = (stderr.trim() || text || stdout.trim()).slice(0, 400);
      if (QUOTA_SIGNS.test(`${stderr}\n${stdout}`)) throw new QuotaError(`${provider.name}: лимит подписки исчерпан. ${detail}`);
      throw new Error(`${provider.name}: команда завершилась с ошибкой${code === null ? '' : ` (код ${code})`}. ${detail || 'Вывода нет.'}`);
    }
    return text;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

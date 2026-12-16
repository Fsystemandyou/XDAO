import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { QuotaError, runCli, type CliProvider } from '../src/llm/cli';

const made: string[] = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A stand-in for a command-line tool: prints the given lines to stdout and stderr, then exits. */
function tool(out: string[], err: string[], code = 0): CliProvider {
  const dir = mkdtempSync(join(tmpdir(), 'xdao-tool-'));
  made.push(dir);
  const file = join(dir, 'tool.js');
  writeFileSync(
    file,
    `process.stdin.resume(); process.stdin.on('end', () => {
       process.stdout.write(${JSON.stringify(out.join('\n'))});
       process.stderr.write(${JSON.stringify(err.join('\n'))});
       process.exit(${code});
     });`,
  );
  return { name: 'gemini-cli', command: `node "${file}"`, promptVia: 'stream-json', timeoutMs: 10_000 };
}

const DENIED =
  'jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.';

describe('telling "out of quota" from other failures', () => {
  it('does not take words on a web page the model read for a quota message', async () => {
    const provider = tool(
      [
        '{"event":"init","init":{"permission_mode":"request-review"}}',
        '{"event":"step_update","step_update":{"text_delta":"The API returned 429 Too Many Requests; rate limit and quota are explained on this page. Try again later."}}',
      ],
      [DENIED],
    );
    await assert.rejects(runCli(provider, 'q'), (e: Error) => !(e instanceof QuotaError) && /auto-denied/.test(e.message));
  });

  it('recognises quota in the final result of the tool', async () => {
    const provider = tool(['{"event":"result","result":{"status":"ERROR","error":"RESOURCE_EXHAUSTED: weekly quota"}}'], []);
    await assert.rejects(runCli(provider, 'q'), QuotaError);
  });

  it('recognises quota in the error stream of the tool', async () => {
    const provider = tool([], ['Error: 429 Too Many Requests'], 1);
    await assert.rejects(runCli(provider, 'q'), QuotaError);
  });

  it('returns the answer of a run that succeeded', async () => {
    const provider = tool(['{"event":"result","result":{"status":"SUCCESS","response":"{\\"ok\\":true}"}}'], []);
    assert.equal(await runCli(provider, 'q'), '{"ok":true}');
  });
});

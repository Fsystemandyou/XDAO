import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliProviderConfigs, visionProviderConfig, type LlmJob } from '../src/llm/providers';

describe('the command line of each job', () => {
  const names = ['LLM_ORDER', 'LLM_SEARCH_ORDER', 'CLAUDE_CLI_COMMAND', 'CLAUDE_CLI_PLOT_COMMAND', 'CLAUDE_CLI_SEARCH_COMMAND', 'CLAUDE_CLI_VISION_COMMAND', 'LLM_MODE', 'LLM_CLI_TIMEOUT_SECONDS', 'LLM_SEARCH_TIMEOUT_SECONDS'];
  const before = new Map(names.map((n) => [n, process.env[n]]));
  const restore = () => names.forEach((n) => (before.get(n) === undefined ? delete process.env[n] : (process.env[n] = before.get(n))));
  beforeEach(() => {
    names.forEach((n) => delete process.env[n]);
    process.env.LLM_ORDER = 'claude';
  });
  afterEach(restore);
  const command = (job?: LlmJob) => cliProviderConfigs(job)[0]!.command;

  it('gives the plot a stronger model than the small calls, and web access only to the search', () => {
    assert.match(command(), /--model haiku/);
    assert.match(command('plot'), /--model sonnet/);
    assert.doesNotMatch(command('plot'), /allowedTools/);
    // No tools at all outside the search, and nothing but the web in it.
    for (const job of [undefined, 'plot'] as const) assert.match(command(job), /--tools "" --strict-mcp-config/);
    assert.match(command('search'), /--tools "WebSearch,WebFetch" .*--strict-mcp-config/);
    assert.match(command('search'), /WebSearch/);
  });

  it('looks at pictures with every tool switched off, and only while Claude is allowed', () => {
    assert.match(visionProviderConfig()!.command, /--tools ""/);
    assert.match(visionProviderConfig(true)!.command, /--model haiku .*--tools ""/);
    assert.doesNotMatch(visionProviderConfig()!.command, /allowedTools|skip-permissions/);
    process.env.LLM_ORDER = 'gemini';
    assert.equal(visionProviderConfig(), null);
    process.env.LLM_ORDER = 'gemini,claude';
    assert.notEqual(visionProviderConfig(), null);
  });

  it('takes the usual waiting time when the one written in the settings is not a number', () => {
    for (const written of ['3m', '0', '-1', 'abc']) {
      process.env.LLM_CLI_TIMEOUT_SECONDS = written;
      process.env.LLM_SEARCH_TIMEOUT_SECONDS = written;
      assert.equal(cliProviderConfigs()[0]!.timeoutMs, 180_000, written);
      assert.equal(cliProviderConfigs('search')[0]!.timeoutMs, 420_000, written);
      assert.equal(visionProviderConfig()!.timeoutMs, 180_000, written);
      assert.equal(visionProviderConfig(true)!.timeoutMs, 180_000, written);
    }
    process.env.LLM_CLI_TIMEOUT_SECONDS = '90';
    assert.equal(visionProviderConfig()!.timeoutMs, 90_000);
  });

  it('uses the command of the operator for the plot too, unless it has one of its own', () => {
    process.env.CLAUDE_CLI_COMMAND = 'my-claude';
    assert.equal(command('plot'), 'my-claude');
    process.env.CLAUDE_CLI_PLOT_COMMAND = 'my-plot';
    assert.equal(command('plot'), 'my-plot');
    assert.equal(command(), 'my-claude');
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readUsage, runCli, stdinFor, unwrapCliOutput, saysQuota } from '../src/llm/cli';

describe('answers of the command-line tools', () => {
  it('reads the Claude Code envelope', () => {
    assert.deepEqual(unwrapCliOutput('{"type":"result","is_error":false,"result":" {\\"a\\":1} "}'), { text: '{"a":1}', failed: false });
    assert.equal(unwrapCliOutput('{"type":"result","is_error":true,"result":"Usage limit reached"}').failed, true);
  });

  it('reads what a call cost, and the model that answered rather than its helper', () => {
    const envelope = JSON.stringify({ type: 'result', result: 'ok', total_cost_usd: 0.03, usage: { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 3000, output_tokens: 40 }, modelUsage: { 'small-one': { costUSD: 0.001 }, 'big-one': { costUSD: 0.029 } } });
    assert.deepEqual(readUsage(`{"type":"system"}\n${envelope}\n`), { model: 'big-one', inputTokens: 3210, outputTokens: 40, costUsd: 0.03 });
    assert.equal(readUsage('plain words'), null);
    assert.equal(readUsage('{"status":"SUCCESS","response":"ok"}'), null);
    assert.equal(readUsage(''), null);
  });

  it('reads the agy envelope and its status', () => {
    assert.deepEqual(unwrapCliOutput('{"conversation_id":"c","status":"SUCCESS","response":"ok","num_turns":1}'), { text: 'ok', failed: false });
    assert.deepEqual(unwrapCliOutput('{"status":"ERROR","error":"quota exceeded"}'), { text: 'quota exceeded', failed: true });
    assert.equal(unwrapCliOutput('{"status":"CANCELED","response":"partial"}').failed, true);
  });

  it('takes the answer from the last result event of an agy stream', () => {
    const stream = [
      '{"event":"init","init":{"cwd":"/tmp/x","tools":["search_web"],"permission_mode":"default"}}',
      '{"event":"step_update","step_update":{"step_index":0,"state":"ACTIVE","text_delta":"{\\"plot\\":"}}',
      'a stray log line',
      '{"event":"result","result":{"conversation_id":"c","status":"SUCCESS","response":"{\\"plot\\":\\"x\\"}","num_turns":1}}',
    ].join('\n');
    assert.deepEqual(unwrapCliOutput(stream), { text: '{"plot":"x"}', failed: false });
  });

  it('treats a stream without a result, or with a failed one, as a failure', () => {
    assert.deepEqual(unwrapCliOutput('{"event":"init","init":{}}\n{"event":"step_update","step_update":{}}'), { text: '', failed: true });
    const failed = unwrapCliOutput('{"event":"init","init":{}}\n{"event":"result","result":{"status":"ERROR","error":"RESOURCE_EXHAUSTED: weekly quota"}}');
    assert.deepEqual(failed, { text: 'RESOURCE_EXHAUSTED: weekly quota', failed: true });
  });

  it('reads the stream of Claude Code, which names its events in "type"', () => {
    const lines = ['{"type":"system","subtype":"init","tools":[]}', '{"type":"assistant","message":{"content":[]}}', '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}'];
    const result = '{"type":"result","is_error":false,"result":"{\\"places\\":[]}"}';
    assert.deepEqual(unwrapCliOutput([...lines, result].join('\n')), { text: '{"places":[]}', failed: false });
    assert.deepEqual(unwrapCliOutput(lines.join('\n')), { text: '', failed: true });
    assert.equal(unwrapCliOutput([...lines, '{"type":"result","is_error":true,"result":"Usage limit reached"}'].join('\n')).failed, true);
  });

  it('puts pictures into the message for Claude Code, and refuses them to the others', async () => {
    const line = stdinFor('claude-message', 'what is here', [Buffer.from('jpeg')]);
    assert.equal(line.trimEnd().split('\n').length, 1);
    const { content } = (JSON.parse(line) as { message: { content: { type: string; source?: { data: string } }[] } }).message;
    assert.deepEqual(content.map((c) => c.type), ['image', 'text']);
    assert.equal(Buffer.from(content[0]!.source!.data, 'base64').toString(), 'jpeg');
    await assert.rejects(runCli({ name: 'x', command: 'echo', promptVia: 'stdin', timeoutMs: 1000 }, 'p', [Buffer.from('a')]));
  });

  it('leaves a plain answer alone, even one that is JSON itself', () => {
    assert.deepEqual(unwrapCliOutput('  {"plot":"x","must_have":[]}  '), { text: '{"plot":"x","must_have":[]}', failed: false });
    assert.deepEqual(unwrapCliOutput('plain words'), { text: 'plain words', failed: false });
  });

  it('wraps the prompt for agy as one JSON line, whatever is inside it', () => {
    const hostile = 'line one\n"; rm -rf / #\n{"event":"user"}';
    const line = stdinFor('stream-json', hostile);
    assert.ok(line.endsWith('\n') && line.trimEnd().split('\n').length === 1);
    assert.deepEqual(JSON.parse(line), { event: 'user', message: { content: hostile } });
    assert.equal(stdinFor('stdin', hostile), hostile);
    assert.equal(stdinFor('file', hostile), '');
  });
});

describe('the words of a used-up limit', () => {
  it('knows what Claude says, and does not take an ordinary failure for it', () => {
    for (const words of [
      "You've hit your session limit · resets 3am",
      "You've hit your limit · resets 9pm",
      "You've hit your weekly Sonnet limit",
      "You've reached your monthly spend limit",
      "You're out of usage credits",
      "You're out of extra usage",
      'Individual quota reached. Please upgrade your subscription',
      'HTTP 429 Too Many Requests',
    ]) assert.ok(saysQuota(words), words);
    for (const words of ['The answer is not JSON', 'Timed out after 180 s', 'The limit of 280 characters applies to the post', 'spawn claude ENOENT']) assert.ok(!saysQuota(words), words);
  });
});

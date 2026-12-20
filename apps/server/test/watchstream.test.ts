import assert from 'node:assert/strict';
import { test } from 'node:test';
import { joinStream, replyText } from '../src/clips/watch';

test('an answer in pieces is put together, without the thoughts and the signs of life', () => {
  const body = [
    ': keep-alive',
    'data: {"event_type":"interaction.created"}',
    'data: {"index":0,"step":{"type":"thought"},"event_type":"step.start"}',
    'data: {"index":0,"delta":{"text":"hm","type":"text"},"event_type":"step.delta"}',
    'data: {"index":1,"step":{"type":"model_output"},"event_type":"step.start"}',
    'data: {"index":1,"delta":{"text":"{\\"found\\":","type":"text"},"event_type":"step.delta"}',
    'data: {"index":1,"delta":{"text":" true}","type":"text"},"event_type":"step.delta"}',
    'data: {"interaction":{"status":"completed","usage":{"total_input_tokens":7,"total_output_tokens":2}},"event_type":"interaction.completed"}',
    'data: [DONE]',
  ].join('\n\n');
  const reply = joinStream(body);
  assert.equal(replyText(reply), '{"found": true}');
  assert.equal(reply.usage?.total_input_tokens, 7);
});

test('a refusal inside the stream is not lost', () => {
  assert.equal(joinStream('data: {"event_type":"error","error":{"message":"busy"}}').error?.message, 'busy');
});

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { answerTag, holdsAnswer } from '../src/etag';

it('the same answer has the same mark, another answer another one', () => {
  assert.equal(answerTag('{"a":1}'), answerTag('{"a":1}'));
  assert.notEqual(answerTag('{"a":1}'), answerTag('{"a":2}'));
  assert.match(answerTag(''), /^"[\w-]+"$/);
});

it('knows its mark as the browser sends it back, also through a proxy that compresses', () => {
  const tag = answerTag('{"a":1}');
  for (const asked of [tag, `W/${tag}`, `"other", ${tag}`, tag.replace(/"$/, '-gzip"'), `W/${tag.replace(/"$/, '-zstd"')}`, [tag]]) assert.equal(holdsAnswer(asked, tag), true, String(asked));
  for (const asked of [undefined, '', '"other"', '*', answerTag('{"a":2}')]) assert.equal(holdsAnswer(asked, tag), false, String(asked));
});

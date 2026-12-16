import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RawPost } from '@xdao/shared';
import { SearchClosed, trustedSearch } from '../src/collector/search';

const post = { id: '1' } as RawPost;

describe('an empty search on X', () => {
  it('means "nobody wrote about it" only when the search itself works', async () => {
    assert.deepEqual(await trustedSearch(async (q) => (q === 'news' ? [post] : []), '"Nell Arden"'), []);
    await assert.rejects(trustedSearch(async () => [], '"Nell Arden"'), SearchClosed);
  });

  it('is not checked when something was found', async () => {
    const asked: string[] = [];
    await trustedSearch(async (q) => (asked.push(q), [post]), '"Nell Arden"');
    assert.deepEqual(asked, ['"Nell Arden"']);
  });
});

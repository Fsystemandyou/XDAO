import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Blame, Suspects } from '../src/llm/blame';

describe('whose fault a failed call is', () => {
  it('an outage of an hour costs the posts nothing and is not knocked at every minute', () => {
    let now = 1_000_000;
    const answered = 900_000; // the last answer came before the outage
    const blame = new Blame(() => answered, () => now);
    for (let i = 0; i < 12; i++) {
      assert.equal(blame.failed(), false);
      assert.equal(blame.resting(), true);
      now += 4 * 60_000;
      assert.equal(blame.resting(), true, 'still resting a minute before the five are over');
      now += 60_000;
      assert.equal(blame.resting(), false);
    }
  });

  it('a question that breaks every call is not forgiven for ever when nobody else asks the models', () => {
    let now = 1_000_000;
    const blame = new Blame(() => 900_000, () => now);
    const verdicts = Array.from({ length: 15 }, () => {
      now += 5 * 60_000;
      return blame.failed();
    });
    assert.deepEqual(verdicts, [...Array<boolean>(12).fill(false), true, true, true]);
  });

  it('a batch that fails between the good ones is caught on its second failure', () => {
    let now = 1_000_000;
    let answered = 0;
    const blame = new Blame(() => answered, () => now);
    const good = () => {
      now += 1000;
      answered = now;
      blame.ok();
    };
    good();
    now += 1000;
    assert.equal(blame.failed(), false); // may have been a hiccup
    good(); // the next pass: fresh posts are answered
    now += 1000;
    assert.equal(blame.failed(), true); // the same batch again: it is the batch
  });

  it('counts its own success between two failures too, when the answer came from a tool nobody else noted', () => {
    let now = 1_000_000;
    const blame = new Blame(() => 900_000, () => now);
    assert.equal(blame.failed(), false);
    now += 1000;
    blame.ok(); // a fallback tool answered this very kind of work
    now += 1000;
    assert.equal(blame.failed(), true);
  });

  it('a question that fails while the models answer others is the posts\' own trouble', () => {
    let now = 1_000_000;
    let answered = 0;
    const blame = new Blame(() => answered, () => now);
    assert.equal(blame.failed(), false); // the first time nobody knows yet
    now += 60_000;
    answered = now; // something else was answered meanwhile
    now += 240_000;
    assert.equal(blame.failed(), true);
    assert.equal(blame.resting(), false);
    answered = now + 1;
    now += 60_000;
    assert.equal(blame.failed(), true);
  });

  it('after an answer there is nothing to wait for', () => {
    const now = 1_000_000;
    const blame = new Blame(() => now - 1, () => now);
    blame.failed();
    assert.equal(blame.resting(), true);
    blame.ok();
    assert.equal(blame.resting(), false);
  });
});

describe('a batch the model answered with nothing', () => {
  const batch = Array.from({ length: 25 }, (_, i) => `p${i}`);

  /** A model that answers with nothing whenever the bad post is among those asked about. */
  const play = (bad: string, arrivals: () => string[] = () => []) => {
    const suspects = new Suspects();
    const waiting = [...batch];
    const attempts = new Map<string, number>();
    let questions = 0;
    let wasted = 0;
    for (let tick = 0; tick < 200 && waiting.length > 0; tick++) {
      waiting.unshift(...arrivals()); // the newest first, as the panel asks
      for (let turn = 0; turn < 4; turn++) {
        const only = suspects.next();
        const asked = (only ? waiting.filter((id) => only.includes(id)) : waiting).filter((id) => (attempts.get(id) ?? 0) < 3).slice(0, 25);
        if (asked.length === 0) {
          if (!only) break;
          suspects.clear();
          continue;
        }
        questions++;
        if (asked.includes(bad)) {
          wasted++;
          // Whoever was asked about pays when the answer is theirs: a neighbour made to pay shows in `attempts`.
          if (suspects.empty(asked)) for (const id of asked) attempts.set(id, (attempts.get(id) ?? 0) + 1);
          break;
        }
        suspects.answered(asked);
        for (const id of asked) waiting.splice(waiting.indexOf(id), 1);
      }
      if (waiting.length === 1 && waiting[0] === bad && (attempts.get(bad) ?? 0) >= 3) break;
    }
    return { left: waiting, attempts, questions, wasted };
  };

  it('is asked again by halves until the post that breaks the question is alone, and only that post pays', () => {
    for (const bad of ['p0', 'p7', 'p24']) {
      const { left, attempts, wasted } = play(bad);
      assert.deepEqual(left, [bad], bad);
      assert.equal(attempts.get(bad), 3);
      assert.equal(attempts.size, 1, 'nobody else lost an attempt');
      assert.ok(wasted <= 9, `${wasted} questions with nothing in the answer`);
    }
  });

  it('gets there also while new posts keep coming', () => {
    let n = 0;
    const { left, attempts, wasted } = play('p7', () => (n < 300 ? [`new${n++}`, `new${n++}`] : []));
    assert.deepEqual(left, ['p7']);
    assert.equal(attempts.get('p7'), 3);
    assert.equal(attempts.size, 1, 'nobody else lost an attempt');
    assert.ok(wasted <= 9, `${wasted} questions with nothing in the answer`);
  });

  it('after three posts found one by one asks the rest alone, and lets a batch pay only when each of it was', () => {
    const suspects = new Suspects();
    for (const id of ['a', 'b', 'c']) assert.equal(suspects.empty([id]), true);
    assert.equal(suspects.next(), null);
    assert.equal(suspects.empty(['d', 'e', 'c']), false, 'two of them were not asked about alone yet');
    assert.deepEqual(suspects.next(), ['d']);
    assert.equal(suspects.empty(['d']), true);
    assert.deepEqual(suspects.next(), ['e'], 'the next of the batch, without asking about all of it again');
    assert.equal(suspects.empty(['e']), true);
    assert.equal(suspects.next(), null);
    assert.equal(suspects.empty(['d', 'e', 'c']), true, 'each was asked about alone and not answered');
    // A post that has just come is asked about alone before anybody pays with it.
    assert.equal(suspects.empty(['f', 'd', 'e']), false);
    assert.deepEqual(suspects.next(), ['f']);
    suspects.answered(['f']);
    assert.equal(suspects.next(), null);
    // And after a real answer nothing found before is taken on trust.
    assert.equal(suspects.empty(['d', 'e']), false);
    assert.deepEqual(suspects.next(), ['d']);
  });

  it('goes back to the usual order when the answer to the second half comes too', () => {
    const suspects = new Suspects();
    suspects.empty(['a', 'b', 'c', 'd']); // a fluke: nobody in it breaks anything
    assert.deepEqual(suspects.next(), ['a', 'b']);
    suspects.answered(['a', 'b']);
    assert.deepEqual(suspects.next(), ['c']);
    suspects.answered(['c']);
    assert.deepEqual(suspects.next(), ['d']);
    suspects.answered(['d']);
    assert.equal(suspects.next(), null);
  });
});

/**
 * A call about some posts failed (no answer in time, the tool fell, the sign-in ran out). Whose fault is it?
 *
 * Posts are given a few attempts and then left alone, so that one post which breaks every call does not
 * stop the rest. But when the models are simply away for a quarter of an hour, every waiting post
 * would spend its attempts in three minutes and never be looked at again. So a failure counts against
 * the posts only when the models answered something else since the last such failure: then the service
 * works, and it is this question that breaks. Otherwise the attempt is given back and the work rests a little.
 *
 * Not without end: when nothing else asks the models, a question that breaks every call looks exactly like
 * an outage. After an hour of failures in a row the attempts count again, and the posts behind it get their turn.
 */

const answeredBy = new Map<string, number>();
const failedBy = new Map<string, string>();
/** Every answer of any model, whatever it was for, and which tool gave it. */
export const noteAnswer = (provider = '', at = Date.now()): void => {
  answeredBy.set(provider, at);
};
/** Which tool failed this kind of work last. */
export const noteFailure = (purpose: string, provider: string): void => {
  failedBy.set(purpose, provider);
};
/**
 * When the tool that last failed this kind of work last answered anything. An answer of another tool says nothing
 * about it: with the labelling tool away for hours and the other one busy with clips, every waiting post would be
 * blamed for the outage. Where it is not known who failed, any answer counts.
 */
export const lastAnswerAt = (purpose?: string): number => {
  const who = purpose === undefined ? undefined : failedBy.get(purpose);
  return who === undefined ? Math.max(0, ...answeredBy.values()) : (answeredBy.get(who) ?? 0);
};

/** After a failure that was nobody's fault: not every minute into a service that is away. */
const REST_MS = 5 * 60_000;
/** So many failures in a row are forgiven: an hour of rests. */
const MOST_FORGIVEN = 12;

export class Blame {
  private failedAt = 0;
  private restUntil = 0;
  private forgiven = 0;
  private okAt = 0;

  constructor(
    private readonly answered: () => number = () => lastAnswerAt(),
    private readonly now: () => number = Date.now,
  ) {}

  /** For one kind of work, as the calls name it. */
  static of(purpose: string): Blame {
    return new Blame(() => lastAnswerAt(purpose));
  }

  /** True while the work waits after a failure. */
  resting(): boolean {
    return this.now() < this.restUntil;
  }

  /** The call failed. True when the attempt should count against the posts. */
  failed(): boolean {
    // Its own work answered since counts as well as the tool's answers to anybody: the last to fail may be a
    // stand-by tool that answers nothing else, or the failure may come after the answer (the database refusing it).
    const works = this.failedAt > 0 && Math.max(this.answered(), this.okAt) > this.failedAt;
    const theirs = works || this.forgiven >= MOST_FORGIVEN;
    this.failedAt = this.now();
    // No rest only when the service is known to work. After an hour of failures the attempts count, but a service
    // that may still be away is not asked every minute for that.
    this.restUntil = works ? 0 : this.now() + REST_MS;
    if (!theirs) this.forgiven++;
    return theirs;
  }

  /**
   * The call was answered: the service works, no need to wait. The time of the last failure is kept:
   * a question that failed a moment ago and fails again right after this answer is itself the trouble.
   */
  ok(): void {
    this.okAt = this.now();
    this.restUntil = 0;
    this.forgiven = 0;
  }
}

/**
 * A batch the model answered with nothing (a refusal over one post, an answer cut off). Asked again whole, it would
 * cost every post in it an attempt, and after three such answers all of them would be left unlabelled for good.
 * Instead that very batch is asked again by halves until the post that breaks the question is alone: only it pays.
 * The halves are of the batch that failed, not "the newest few": posts keep coming, and with them the one that breaks
 * the question would never be the only one asked about.
 *
 * One rule holds everywhere here: a post pays for an answer that held nothing only when it was asked about alone,
 * or when every post asked about with it had been asked about alone and got no answer either. So a post the model
 * does answer about never pays for its neighbours. When the model answers nobody at all, that costs a question a
 * post and a few more: the price of not taking it on trust (five shorter ways each left good posts unlabelled
 * in some case an independent reader found).
 */
/** So long without an answer that held nothing, and what was found before says nothing about what comes next. */
const GUILTY_MS = 30 * 60_000;
/** After so many posts in a row asked about alone and not answered, the rest are asked one by one, not by halves. */
const IN_A_ROW = 3;

export class Suspects {
  private ids: string[] | null = null;
  /** The posts asked about alone and not answered, with not one real answer since the first of them. */
  private refused = new Set<string>();
  /** The batch whose posts are being asked about one by one. */
  private batch: string[] = [];
  private emptyAt = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** Whom to ask about next: half of the batch under suspicion, or null when there is none and whoever waits is asked. */
  next(): string[] | null {
    if (!this.ids) return null;
    return this.ids.slice(0, Math.ceil(this.ids.length / 2));
  }

  /** The answer held nothing for anybody asked. True when those asked about pay for it with an attempt. */
  empty(asked: string[]): boolean {
    // One more of the same keeps what was found alive, however slowly the dispatcher ticks; a long quiet ends it.
    if (this.now() - this.emptyAt > GUILTY_MS) this.forget();
    this.emptyAt = this.now();
    if (asked.length <= 1) {
      const id = asked[0];
      if (id === undefined) return this.broke(asked);
      this.refused.add(id);
      // The first few are asked about alone until they are given up: the usual case is one such post or two.
      if (this.refused.size < IN_A_ROW) return this.broke(asked);
      // After that each pays once alone, and the next of its batch not yet asked about alone has its turn.
      const following = this.batch.find((other) => !this.refused.has(other));
      this.ids = following === undefined ? null : [following];
      return true;
    }
    if (this.refused.size < IN_A_ROW) return this.broke(asked);
    // Several posts in a row were found to blame and nothing was really answered between them: either the model
    // answers nobody (a refusal by its rules, an answer in a shape this does not read), or many posts here are
    // refused. Halving would cost several questions a post, so each post not yet asked about alone is, the newest
    // first: posts that have just come are the likeliest to be answered, and one answer brings the usual order back.
    this.batch = [...asked];
    const pick = asked.find((id) => !this.refused.has(id));
    this.ids = pick === undefined ? null : [pick];
    // Every one of them was asked about alone and not answered: only then do they pay together.
    return pick === undefined;
  }

  /**
   * The call about these failed and the failure counts. The same halving, and here without end: a call that
   * fails costs little, and when the models are away for hours one post pays at a time, not every post waiting.
   */
  broke(asked: string[]): boolean {
    this.ids = asked.length > 0 ? [...asked] : null;
    return asked.length <= 1;
  }

  /** An answer came for these: they are not the trouble. The rest of the batch stays under suspicion. */
  answered(asked: string[]): void {
    this.forget();
    if (!this.ids) return;
    const cleared = new Set(asked);
    this.ids = this.ids.filter((id) => !cleared.has(id));
    if (this.ids.length === 0) this.ids = null;
  }

  /** Those under suspicion wait no more (given up on, changed, removed): back to the usual order. */
  clear(): void {
    this.ids = null;
  }

  private forget(): void {
    this.refused.clear();
    this.batch = [];
  }
}

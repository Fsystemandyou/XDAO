/**
 * Tries model providers in order: the first one answers, and when its quota is used up
 * the next one takes over. A provider that ran out of quota is left alone for a while
 * instead of being asked again on every call.
 *
 * A call that fails for another reason (no answer in time, the tool refused) is an error
 * of that call: by default the next provider is NOT asked, because the second provider's
 * subscription is not there to pay for the first one's faults. `fallbackOnError` turns
 * that on for those who prefer an answer at any price.
 */
import { QuotaError } from './cli';

export interface Provider {
  name: string;
  generate: (prompt: string) => Promise<string>;
}

export interface ChainEvent {
  provider: string;
  status: 'ok' | 'quota' | 'error';
  error?: string;
  /** How long the call took, milliseconds. */
  ms: number;
}

/** The tool's own words about when the quota comes back, "Resets in 149h41m10s", in milliseconds. Null when it does not say. */
export function resetIn(message: string): number | null {
  const m = /resets? in\s+(?=\d)(?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+(?:\.\d+)?)s)?/i.exec(message);
  if (!m) return null;
  const ms = (Number(m[1] ?? 0) * 86_400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0)) * 1000;
  return ms > 0 ? ms : null;
}

/** Even a quota that comes back in a week is asked about a few times a day: the owner may have bought more. */
const LONGEST_REST_MS = 6 * 3_600_000;

export class ProviderChain {
  private readonly restingUntil = new Map<string, number>();

  constructor(
    private readonly providers: Provider[],
    private readonly cooldownMs: number,
    private readonly onEvent: (event: ChainEvent) => void = () => undefined,
    private readonly now: () => number = Date.now,
    private readonly fallbackOnError = false,
  ) {}

  get configured(): boolean {
    return this.providers.length > 0;
  }

  /**
   * Throws QuotaError only when every provider is out of quota; when at least one
   * of them failed for another reason, throws that failure.
   */
  async generate(prompt: string, onEvent: (event: ChainEvent) => void = this.onEvent): Promise<{ text: string; provider: string }> {
    if (!this.configured) throw new Error('Не настроен ни один способ вызова ИИ. Проверьте .env.');

    let lastQuota: QuotaError | null = null;
    let lastFailure: Error | null = null;
    for (const provider of this.providers) {
      if ((this.restingUntil.get(provider.name) ?? 0) > this.now()) continue;
      const started = this.now();
      try {
        const text = await provider.generate(prompt);
        onEvent({ provider: provider.name, status: 'ok', ms: this.now() - started });
        return { text, provider: provider.name };
      } catch (err) {
        const ms = this.now() - started;
        if (err instanceof QuotaError) {
          const rest = Math.min(LONGEST_REST_MS, resetIn(err.message) ?? this.cooldownMs);
          this.restingUntil.set(provider.name, this.now() + Math.max(rest, this.cooldownMs));
          onEvent({ provider: provider.name, status: 'quota', error: err.message, ms });
          lastQuota = err;
          continue; // the next provider takes over
        }
        lastFailure = err instanceof Error ? err : new Error(String(err));
        onEvent({ provider: provider.name, status: 'error', error: lastFailure.message, ms });
        if (!this.fallbackOnError) throw lastFailure;
        // Asked for: not a reason to rest the provider, but try the next one.
      }
    }
    throw lastFailure ?? lastQuota ?? new QuotaError('Все способы вызова ИИ ждут обновления лимита.');
  }
}

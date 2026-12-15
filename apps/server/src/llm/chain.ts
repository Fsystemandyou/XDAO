/**
 * Tries model providers in order: the first one answers; when its quota is used up
 * or its call fails (no answer in time, the tool refused), the next one takes over.
 * A provider that ran out of quota is left alone for a while instead of being asked
 * again on every call; a provider that merely failed is tried again next time.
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

export class ProviderChain {
  private readonly restingUntil = new Map<string, number>();

  constructor(
    private readonly providers: Provider[],
    private readonly cooldownMs: number,
    private readonly onEvent: (event: ChainEvent) => void = () => undefined,
    private readonly now: () => number = Date.now,
  ) {}

  get configured(): boolean {
    return this.providers.length > 0;
  }

  /**
   * Throws QuotaError only when every provider is out of quota; when at least one
   * of them failed for another reason, throws that failure.
   */
  async generate(prompt: string): Promise<{ text: string; provider: string }> {
    if (!this.configured) throw new Error('Не настроен ни один способ вызова ИИ. Проверьте .env.');

    let lastQuota: QuotaError | null = null;
    let lastFailure: Error | null = null;
    for (const provider of this.providers) {
      if ((this.restingUntil.get(provider.name) ?? 0) > this.now()) continue;
      const started = this.now();
      try {
        const text = await provider.generate(prompt);
        this.onEvent({ provider: provider.name, status: 'ok', ms: this.now() - started });
        return { text, provider: provider.name };
      } catch (err) {
        const ms = this.now() - started;
        if (err instanceof QuotaError) {
          this.restingUntil.set(provider.name, this.now() + this.cooldownMs);
          this.onEvent({ provider: provider.name, status: 'quota', error: err.message, ms });
          lastQuota = err;
          continue; // the next provider takes over
        }
        lastFailure = err instanceof Error ? err : new Error(String(err));
        this.onEvent({ provider: provider.name, status: 'error', error: lastFailure.message, ms });
        // Not a reason to rest the provider, but no reason to give up either: try the next one.
      }
    }
    throw lastFailure ?? lastQuota ?? new QuotaError('Все способы вызова ИИ ждут обновления лимита.');
  }
}

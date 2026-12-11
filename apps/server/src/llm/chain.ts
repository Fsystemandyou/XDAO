/**
 * Tries model providers in order: the first one answers, and when its quota is
 * used up the next one takes over. A provider that ran out of quota is left
 * alone for a while instead of being asked again on every call.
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

  /** Throws QuotaError only when every provider is out of quota. */
  async generate(prompt: string): Promise<{ text: string; provider: string }> {
    if (!this.configured) throw new Error('Не настроен ни один способ вызова ИИ. Проверьте .env.');

    let lastQuota: QuotaError | null = null;
    for (const provider of this.providers) {
      if ((this.restingUntil.get(provider.name) ?? 0) > this.now()) continue;
      try {
        const text = await provider.generate(prompt);
        this.onEvent({ provider: provider.name, status: 'ok' });
        return { text, provider: provider.name };
      } catch (err) {
        if (err instanceof QuotaError) {
          this.restingUntil.set(provider.name, this.now() + this.cooldownMs);
          this.onEvent({ provider: provider.name, status: 'quota', error: err.message });
          lastQuota = err;
          continue; // the next provider takes over
        }
        this.onEvent({ provider: provider.name, status: 'error', error: err instanceof Error ? err.message : String(err) });
        throw err;
      }
    }
    throw lastQuota ?? new QuotaError('Все способы вызова ИИ ждут обновления лимита.');
  }
}

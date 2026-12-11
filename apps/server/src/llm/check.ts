/**
 * Checks that the model tools answer:  npm run llm:check
 * Asks each configured command-line tool one tiny question and prints what came back.
 * Needs no database.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractJson } from '@xdao/shared';
import { QuotaError, runCli } from './cli';

const envFile = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

// Imported after .env is loaded, because the provider list is read from it.
const { cliProviderConfigs, llmMode } = await import('./providers');

const PROMPT = 'Reply with exactly this JSON and nothing else: {"ok": true, "word": "привет"}';

if (llmMode() === 'api') {
  console.log('LLM_MODE=api: используется ключ GEMINI_API_KEY, командные инструменты не проверяю.');
} else {
  let working = 0;
  for (const provider of cliProviderConfigs()) {
    console.log(`\n[${provider.name}] команда: ${provider.command}`);
    console.log(`[${provider.name}] запрос передаётся через: ${provider.promptVia === 'file' ? 'файл prompt.md' : 'стандартный ввод'}`);
    const started = Date.now();
    try {
      const text = await runCli(provider, PROMPT);
      const parsed = extractJson(text) as { ok?: boolean } | undefined;
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      if (parsed?.ok === true) {
        working++;
        console.log(`[${provider.name}] РАБОТАЕТ, ответ за ${seconds} с`);
      } else {
        console.log(`[${provider.name}] ответил, но не тем, что просили (${seconds} с). Ответ:\n${text.slice(0, 600)}`);
      }
    } catch (err) {
      const kind = err instanceof QuotaError ? 'ЛИМИТ ИСЧЕРПАН' : 'НЕ РАБОТАЕТ';
      console.log(`[${provider.name}] ${kind}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(working > 0 ? `\nИтог: работает инструментов: ${working}.` : '\nИтог: ни один инструмент не ответил. Пришлите этот вывод целиком.');
}

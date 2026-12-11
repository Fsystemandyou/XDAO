/**
 * Minimal Gemini client over plain HTTPS. The REST endpoint is used directly
 * instead of the SDK: one request shape to keep stable, no extra dependency.
 * Every call is written to llm_calls for quota and cost tracking.
 */
import { pool } from '../db';
import { QuotaError } from './cli';

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const TIMEOUT_MS = 60_000;

export const geminiModel = () => process.env.GEMINI_MODEL || 'gemini-3.6-flash';
export const geminiConfigured = () => Boolean(process.env.GEMINI_API_KEY);

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  error?: { code?: number; status?: string; message?: string };
}

async function logCall(purpose: string, status: string, usage: GeminiResponse['usageMetadata'], error?: string) {
  await pool
    .query(
      `insert into llm_calls (provider, model, purpose, input_tokens, output_tokens, status, error)
       values ('gemini', $1, $2, $3, $4, $5, $6)`,
      [geminiModel(), purpose, usage?.promptTokenCount ?? null, usage?.candidatesTokenCount ?? null, status, error?.slice(0, 500) ?? null],
    )
    .catch(() => undefined); // Bookkeeping must never break the call itself.
}

async function post(body: unknown): Promise<{ status: number; json: GeminiResponse }> {
  const res = await fetch(`${ENDPOINT}/${encodeURIComponent(geminiModel())}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY ?? '' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const json = (await res.json().catch(() => ({}))) as GeminiResponse;
  return { status: res.status, json };
}

/**
 * Asks for a JSON answer that follows `schema` and returns the answer text.
 * The caller validates the content: a schema narrows the answer, it does not make it trustworthy.
 */
export async function generateJson(
  prompt: string,
  schema: Record<string, unknown>,
  purpose: string,
  webSearch = false,
): Promise<string> {
  if (!geminiConfigured()) throw new Error('GEMINI_API_KEY не задан в .env.');

  // With Google Search switched on the answer comes as plain text: the format is described
  // in the prompt and the caller extracts and validates the JSON.
  const request = (withSchema: boolean) =>
    webSearch
      ? {
          contents: [{ role: 'user', parts: [{ text: `${prompt}\n\nAnswer with one JSON value and nothing else. It must match this JSON Schema:\n${JSON.stringify(schema)}` }] }],
          tools: [{ google_search: {} }],
        }
      : {
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0,
            responseMimeType: 'application/json',
            ...(withSchema ? { responseJsonSchema: schema } : {}),
          },
        };

  let { status, json } = await post(request(true));
  // If this API version does not accept the schema field, fall back to plain JSON mode:
  // the prompt already describes the format and the caller validates the answer.
  if (status === 400 && /schema/i.test(json.error?.message ?? '')) {
    ({ status, json } = await post(request(false)));
  }

  if (status === 429 || json.error?.status === 'RESOURCE_EXHAUSTED') {
    await logCall(purpose, 'quota', json.usageMetadata, json.error?.message);
    throw new QuotaError(json.error?.message ?? 'Лимит Gemini исчерпан.');
  }
  if (status !== 200) {
    const message = json.error?.message ?? `HTTP ${status}`;
    await logCall(purpose, 'error', json.usageMetadata, message);
    throw new Error(`Gemini: ${message}`);
  }

  const text = (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
  await logCall(purpose, text ? 'ok' : 'empty', json.usageMetadata);
  if (!text) throw new Error('Gemini вернул пустой ответ.');
  return text;
}

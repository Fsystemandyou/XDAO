import assert from 'node:assert/strict';
import { it } from 'node:test';
import { formatReport, type ReportData } from '../src/report';

const empty: ReportData = {
  accounts: [], tasks: { queued: 0, running: 0, done24h: 0, failed24h: 0 }, taskErrors: [], posts: { last24h: 0, unlabeled: 0, gaveUp: 0 },
  llmTotals: [], llmCalls: [], jobs: [], threads: [], candidates: [],
};

it('the report says in words why a post was not written', () => {
  const at = new Date('2026-12-16T02:00:00Z');
  const text = formatReport(
    { ...empty, jobs: [{ kind: 'write', state: 'error', name: 'Mirela Stroud', seconds: 41, error: 'Лимит ИИ\nисчерпан.', createdAt: at }], llmTotals: [{ purpose: 'post_check', provider: 'claude-cli', ok: 2, quota: 0, error: 0 }] },
    at,
    'Europe/Warsaw',
  );
  assert.ok(text.includes('16.12 03:00:00 · написать · Mirela Stroud · не вышло за 41 с · Лимит ИИ исчерпан.'));
  assert.ok(text.includes('сверка фактов · claude-cli: ответил 2'));
  // A wrong zone name in .env must not cost the report.
  assert.ok(formatReport(empty, at, 'Nowhere/Here').includes('== Нити'));
});

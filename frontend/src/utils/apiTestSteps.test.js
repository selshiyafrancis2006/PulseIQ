import { describe, expect, test } from 'vitest';
import { draftsFromText, fromDraft, toDraft } from './apiTestSteps';

const FULL_STEP = {
  name: 'Login',
  method: 'POST',
  url: 'https://example.com/login',
  headers: { 'Content-Type': 'application/json' },
  body: { user: 'a', pass: '{{PASSWORD}}' },
  timeout_ms: 5000,
  assertions: {
    status: { min: 200, max: 299 },
    max_response_time_ms: 800,
    body: { 'data.id': 42, 'data.code': '42', 'data.name': 'PulseIQ', ref: '{{id}}' },
    body_exists: { 'data.token': true },
    headers_contain: { 'content-type': 'json' },
    text_contains: 'ok',
  },
  extract: { token: 'data.token' },
};

describe('API test step drafts', () => {
  test('round-trips every supported field without changing types', () => {
    expect(fromDraft(toDraft(FULL_STEP))).toEqual(FULL_STEP);
  });

  test('keeps a plain-text body as text', () => {
    const step = { method: 'POST', url: 'https://example.com', body: 'a=1' };

    expect(fromDraft(toDraft(step))).toEqual(step);
  });

  test('leaves anything it cannot show to JSON mode', () => {
    expect(draftsFromText('not json')).toBeNull();
    expect(draftsFromText('{}')).toBeNull();
    expect(draftsFromText('[{"url":"x","unknown":1}]')).toBeNull();
    expect(draftsFromText('[{"url":"x","assertions":{"nope":1}}]')).toBeNull();
  });

  test.each([
    ['a duplicate header', { headers: [{ key: 'a', value: '1' }, { key: 'a', value: '2' }] }, /twice/],
    ['an unnamed header', { headers: [{ key: '', value: '1' }] }, /name/],
    ['bad body JSON', { bodyMode: 'json', bodyText: '{' }, /not valid JSON/],
    ['a bad timeout', { timeout: 'soon' }, /whole number/],
    ['a bad range', { checks: [{ type: 'status_range', target: '', value: '2xx' }] }, /200-299/],
    ['a missing path', { checks: [{ type: 'body', target: '', value: '1' }] }, /field path/],
  ])('reports %s', (_label, change, message) => {
    const draft = { ...toDraft({ method: 'GET', url: 'https://example.com' }), ...change };

    expect(() => fromDraft(draft)).toThrow(message);
  });
});

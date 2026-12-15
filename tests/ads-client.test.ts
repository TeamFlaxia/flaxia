import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type CatalogEntry, isHttpUrl, localDay, mergeReports, reportImpressions, toAd } from '../src/lib/ads/api.ts';

test('isHttpUrl accepts only absolute http(s) URLs', () => {
  assert.equal(isHttpUrl('https://example.com/landing'), true);
  assert.equal(isHttpUrl('http://example.com/landing'), true);

  assert.equal(isHttpUrl(null), false);
  assert.equal(isHttpUrl(undefined), false);
  assert.equal(isHttpUrl(''), false);
  assert.equal(isHttpUrl('javascript:alert(1)'), false);
  assert.equal(isHttpUrl('JaVaScRiPt:alert(1)'), false);
  assert.equal(isHttpUrl('data:text/html,x'), false);
  assert.equal(isHttpUrl('/relative'), false);
  assert.equal(isHttpUrl('not a url'), false);
});

test('toAd maps a catalog entry and drops unsafe URLs', () => {
  const entry: CatalogEntry = {
    id: 'ad_1',
    text: 'Try Flaxia Ads',
    payloadType: 'image',
    thumbnailUrl: 'https://ads.flaxia.app/v1/ads/ad_1/thumb.png',
    clickUrl: 'https://example.com/landing',
  };
  assert.deepEqual(toAd(entry), {
    id: 'ad_1',
    body_text: 'Try Flaxia Ads',
    payload_type: 'image',
    click_url: 'https://example.com/landing',
    thumbnail_url: 'https://ads.flaxia.app/v1/ads/ad_1/thumb.png',
  });

  const unsafe = toAd({
    id: 'ad_2',
    text: 'unsafe',
    payloadType: null,
    thumbnailUrl: 'javascript:alert(1)',
    clickUrl: 'javascript:alert(1)',
  });
  assert.equal(unsafe.click_url, null);
  assert.equal(unsafe.thumbnail_url, null);
  assert.equal(unsafe.payload_type, null);
});

test('mergeReports merges by ad and day and drops empty or malformed rows', () => {
  const merged = mergeReports([
    { adId: 'a', day: '2026-12-12', impressions: 1, clicks: 0 },
    { adId: 'a', day: '2026-12-12', impressions: 2, clicks: 1 },
    { adId: 'a', day: '2026-12-13', impressions: 1, clicks: 0 },
    { adId: 'b', day: '2026-12-12', impressions: 0, clicks: 0 },
    { adId: 'c', day: 'not-a-day', impressions: 1, clicks: 0 },
  ]);

  assert.deepEqual(merged, [
    { adId: 'a', day: '2026-12-12', impressions: 3, clicks: 1 },
    { adId: 'a', day: '2026-12-13', impressions: 1, clicks: 0 },
  ]);
});

test('reportImpressions posts one aggregate request and never identifiers', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  await reportImpressions(
    [
      { adId: 'a', day: '2026-12-12', impressions: 1, clicks: 0 },
      { adId: 'a', day: '2026-12-12', impressions: 1, clicks: 1 },
    ],
    fakeFetch,
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://ads.flaxia.app/v1/report');
  assert.equal(calls[0].init.method, 'POST');

  const body = JSON.parse(String(calls[0].init.body)) as {
    reports: { adId: string; day: string; impressions: number; clicks: number }[];
  };
  assert.deepEqual(body.reports, [{ adId: 'a', day: '2026-12-12', impressions: 2, clicks: 1 }]);
  assert.deepEqual(Object.keys(body.reports[0]).sort(), ['adId', 'clicks', 'day', 'impressions']);
});

test('reportImpressions is a no-op for empty input and swallows failures', async () => {
  let calls = 0;
  const fakeFetch = (async () => {
    calls += 1;
    throw new Error('network down');
  }) as typeof fetch;

  await reportImpressions([], fakeFetch);
  assert.equal(calls, 0);

  await reportImpressions([{ adId: 'a', day: '2026-12-12', impressions: 1, clicks: 0 }], fakeFetch);
  assert.equal(calls, 1);
});

test('localDay formats the local calendar day', () => {
  assert.equal(localDay(new Date(2026, 11, 12, 9, 30)), '2026-12-12');
  assert.equal(localDay(new Date(2026, 0, 5)), '2026-01-05');
});

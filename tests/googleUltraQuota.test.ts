import { expect, test } from 'bun:test';
import { parseGoogleUltraGroup } from '@/features/quota/providers/googleUltra/data';
import { resolveQuotaProviderType } from '@/features/quota/logic';
import { buildTimelineLanes, laneHasWindow } from '@/features/quota/quotaTimelineModel';
import { buildQuotaFamilySummary, buildQuotaRowModel } from '@/utils/quota';

test('SIWG uses its built-in quota adapter unless disabled', () => {
  const file = { name: 'fixture.json', type: 'google-ultra', supportsQuota: true };
  expect(resolveQuotaProviderType(file)).toBe('google-ultra');
  expect(resolveQuotaProviderType({ ...file, disabled: true })).toBeNull();
});

test('keeps fractional remaining quota, reset instant and proto3 zero', () => {
  const resetTime = '2026-12-09T08:00:00Z';
  const group = parseGoogleUltraGroup('example', {
    quotaItems: [{ type: 'TOKENS', resetTime, remainingPercentage: 99.9 }, { type: 'REQUESTS' }],
  });
  expect(group?.buckets[0]?.remainingFraction).toBeCloseTo(0.999);
  expect(group?.buckets[0]?.resetAtMs).toBe(Date.parse(resetTime));
  expect(group?.buckets[1]?.remainingFraction).toBe(0);
});

test('shows SIWG readings and partial errors in the compact quota family', () => {
  const group = parseGoogleUltraGroup('gemini-example', {
    quotaItems: [{ type: 'TOKENS', remainingPercentage: 62.5, resetTime: '2026-12-11T08:00:00Z' }],
  });
  expect(group).not.toBeNull();
  const model = buildQuotaRowModel('google-ultra', {
    status: 'success',
    groups: [group!],
    modelErrors: ['other-model: unavailable'],
  });
  expect(model?.windows).toEqual([
    expect.objectContaining({
      columnId: 'google-ultra|gemini-example:TOKENS:0',
      remainingPercent: 62.5,
      resetAtMs: Date.parse('2026-12-11T08:00:00Z'),
    }),
  ]);
  expect(model?.notes[0]?.valueParams).toEqual({ message: 'other-model: unavailable' });
  expect(
    buildQuotaFamilySummary('google-ultra', [{ key: 'fixture', model }], Date.UTC(2026, 11, 10))
      .binding?.totalRemainingPercent
  ).toBe(63);
});

test('SIWG quota resets do not appear on the timeline', () => {
  const group = parseGoogleUltraGroup('example', {
    quotaItems: [{ type: 'TOKENS', resetTime: '2026-12-09T08:00:00Z' }],
  });
  const quota = { status: 'success', groups: [group] };
  const lanes = buildTimelineLanes({
    name: 'fixture',
    displayName: 'fixture',
    provider: 'google-ultra',
    quota,
  });
  expect(lanes.some(laneHasWindow)).toBe(false);
});

test('missing or malformed items do not report a depleted quota', () => {
  for (const body of [
    null,
    {},
    { quotaItems: [] },
    { quotaItems: [{}] },
    { quotaItems: [{ type: 'TOKENS', remainingPercentage: null }] },
    { quotaItems: [{ type: 'TOKENS', remainingPercentage: 101 }] },
  ])
    expect(parseGoogleUltraGroup('example', body)).toBeNull();
});

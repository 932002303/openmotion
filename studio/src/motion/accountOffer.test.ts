import { expect, it } from 'vitest';
import { activeAccountOffer, buildSubscriptionUrl, consolePlansHref, consolePlansUrl, subscriptionEntryId, type AccountOffer } from './accountOffer';

const campaign: AccountOffer = { title: 'Multimodal from $14/mo', detail: 'detail', startsAt: '2026-11-27T00:00:00Z', endsAt: '2026-12-04T23:59:59Z' };

it('shows a campaign only inside its window, including both boundaries', () => {
  expect(activeAccountOffer(Date.parse('2026-11-26T23:59:59Z'), campaign)).toBeNull();
  expect(activeAccountOffer(Date.parse('2026-11-27T00:00:00Z'), campaign)).toBe(campaign);
  expect(activeAccountOffer(Date.parse('2026-12-04T23:59:59Z'), campaign)).toBe(campaign);
  expect(activeAccountOffer(Date.parse('2026-12-05T00:00:00Z'), campaign)).toBeNull();
});

it('keeps a standing offer without an end date and hides a disabled one', () => {
  const standing = { ...campaign, endsAt: undefined };
  expect(activeAccountOffer(Date.parse('2030-01-01T00:00:00Z'), standing)).toBe(standing);
  expect(activeAccountOffer(Date.parse('2026-12-01T00:00:00Z'), null)).toBeNull();
});

it('reads the entry id of a direct or handoff subscription address', () => {
  const direct = buildSubscriptionUrl('https://open-design.ai/cloud');
  expect(subscriptionEntryId(direct)).toBe(new URL(direct).searchParams.get('od_entry_id'));
  const handoff = buildSubscriptionUrl('https://open-design.ai', 'openmotion_manage_subscription', { useUpgradeHandoff: true, targetPath: '/dashboard' });
  expect(subscriptionEntryId(handoff)).toBe(new URL(handoff, 'https://studio.example').searchParams.get('od_entry_id'));
  expect(subscriptionEntryId(direct)).not.toBe(subscriptionEntryId(handoff));
  expect(subscriptionEntryId('https://open-design.ai/dashboard?billing=plan')).toBeUndefined();
  expect(subscriptionEntryId('')).toBeUndefined();
});

it('normalizes the console address to one plans dialog path', () => {
  const path = (consoleUrl?: string | null) => { const url = consolePlansUrl(consoleUrl); return url.origin + url.pathname + url.search; };
  expect(path('https://open-design.ai/cloud')).toBe('https://open-design.ai/cloud/dashboard?billing=plan');
  expect(path('https://open-design.ai/cloud/')).toBe('https://open-design.ai/cloud/dashboard?billing=plan');
  expect(path('https://open-design.ai/cloud/dashboard')).toBe('https://open-design.ai/cloud/dashboard?billing=plan');
  expect(path('https://open-design.ai')).toBe('https://open-design.ai/cloud/dashboard?billing=plan');
  expect(path('https://console.example.test')).toBe('https://console.example.test/dashboard?billing=plan');
  expect(path('https://staging.open-design.ai/cloud')).toBe('https://staging.open-design.ai/cloud/dashboard?billing=plan');
  expect(path(undefined)).toBe('https://open-design.ai/cloud/dashboard?billing=plan');
  expect(path('not a url')).toBe('https://open-design.ai/cloud/dashboard?billing=plan');
  expect(path('https://user:pw@evil.example/cloud')).toBe('https://open-design.ai/cloud/dashboard?billing=plan');
});

it('builds the direct and handoff plans addresses the same way for every entry', () => {
  const params = new URLSearchParams({ od_entry_id: 'e1', utm_source: 'openmotion' });
  const direct = new URL(consolePlansHref('https://open-design.ai/cloud/dashboard', params));
  expect(direct.origin + direct.pathname).toBe('https://open-design.ai/cloud/dashboard');
  expect(direct.searchParams.get('billing')).toBe('plan');
  expect(direct.searchParams.get('od_entry_id')).toBe('e1');
  const handoff = new URL(consolePlansHref('https://open-design.ai/cloud', params, { targetPath: '/dashboard', requireAuth: true, expectedAppUserId: 'u1' }), 'https://studio.example');
  expect(handoff.pathname).toBe('/auth/upgrade-handoff');
  expect(Object.fromEntries(handoff.searchParams)).toEqual({
    targetPath: '/dashboard', requireAuth: '1', expectedAppUserId: 'u1', billing: 'plan', od_entry_id: 'e1', utm_source: 'openmotion',
  });
  const subscription = new URL(buildSubscriptionUrl('https://open-design.ai/cloud/dashboard'));
  expect(subscription.origin + subscription.pathname).toBe('https://open-design.ai/cloud/dashboard');
  expect(subscription.searchParams.get('billing')).toBe('plan');
});

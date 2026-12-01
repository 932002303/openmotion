// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudAccountSummary } from './AccountSettings';

const host = vi.hoisted(() => ({ desktop: false, open: vi.fn<(url: string) => Promise<unknown>>() }));
vi.mock('../utils/platformHost', () => ({ isDesktopApp: () => host.desktop, openBillingAndRefreshOnFocus: (url: string) => host.open(url) }));

const { openResumePlans, resumePlansHref } = await import('./upgradeResumePlans');

const account = { state: 'signed-in', plan: 'free', consoleUrl: 'https://open-design.ai/cloud', authMode: 'oidc' } as CloudAccountSummary;

afterEach(() => {
  host.desktop = false;
  host.open.mockReset();
  vi.restoreAllMocks();
});

describe('resumePlansHref', () => {
  it('keeps the original entry id and marks the visit as a sign-in resume on monthly', () => {
    const url = new URL(resumePlansHref(account, { mode: 'upgrade', hookId: 'bf_banner', entryId: '11111111-2222-4333-8444-555555555555' }, { desktop: true }));
    expect(url.origin + url.pathname).toBe('https://open-design.ai/cloud/dashboard');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      billing: 'plan', od_entry_id: '11111111-2222-4333-8444-555555555555', utm_source: 'openmotion', utm_medium: 'banner',
      utm_content: 'signin_resume', interval: 'monthly',
    });
  });
});

describe('openResumePlans', () => {
  it('opens the system browser on desktop and falls back when it cannot', async () => {
    host.desktop = true;
    host.open.mockResolvedValueOnce({ opened: true });
    await expect(openResumePlans('https://x.test/')).resolves.toBe('external');
    host.open.mockResolvedValueOnce({ opened: false });
    await expect(openResumePlans('https://x.test/')).resolves.toBe('popup_blocked');
    host.open.mockRejectedValueOnce(new Error('no browser'));
    await expect(openResumePlans('https://x.test/')).resolves.toBe('popup_blocked');
  });

  it('reports a blocked new tab inside an embedded frame', async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue({} as Window);
    vi.spyOn(window, 'open').mockReturnValue(null);
    await expect(openResumePlans('https://x.test/')).resolves.toBe('popup_blocked');
  });
});

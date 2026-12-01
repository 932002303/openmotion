// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { CloudAccountSummary } from './AccountSettings';
import {
  UPGRADE_RESUME_KEY,
  UPGRADE_RESUME_TTL_MS,
  clearUpgradeIntent,
  decideUpgradeResume,
  peekUpgradeIntent,
  rememberUpgradeIntent,
  resetUpgradeResumeForTest,
} from './upgradeResume';

const account = (plan: string | undefined, extra: Partial<CloudAccountSummary> = {}): CloudAccountSummary =>
  ({ state: 'signed-in', consoleUrl: 'https://open-design.ai/cloud', authMode: 'oidc', plan, ...extra }) as CloudAccountSummary;

afterEach(() => {
  clearUpgradeIntent();
  resetUpgradeResumeForTest();
  localStorage.clear();
});

describe('upgrade intent across sign-in', () => {
  it('stores only the hook, gate attribution and time, and defaults the reason to guest sign-in', () => {
    rememberUpgradeIntent('studio_generate', { modality: 'video', modelId: 'seedance-2.5' }, 1_000);
    const stored = JSON.parse(localStorage.getItem(UPGRADE_RESUME_KEY)!);
    expect(stored).toEqual({ hookId: 'studio_generate', attribution: { modality: 'video', modelId: 'seedance-2.5', gateReason: 'guest_signin' }, savedAt: 1_000 });
    expect(peekUpgradeIntent(2_000)?.hookId).toBe('studio_generate');
  });

  it('expires after the TTL and ignores unknown hook ids', () => {
    rememberUpgradeIntent('bf_banner', undefined, 0);
    expect(peekUpgradeIntent(UPGRADE_RESUME_TTL_MS + 1)).toBeNull();
    expect(localStorage.getItem(UPGRADE_RESUME_KEY)).toBeNull();
    resetUpgradeResumeForTest();
    localStorage.setItem(UPGRADE_RESUME_KEY, JSON.stringify({ hookId: 'not_a_hook', savedAt: Date.now() }));
    expect(peekUpgradeIntent()).toBeNull();
  });

  it('treats storage as the source of truth when another window cleared it', () => {
    rememberUpgradeIntent('header_pricing');
    localStorage.removeItem(UPGRADE_RESUME_KEY);
    expect(peekUpgradeIntent()).toBeNull();
  });

  it('keeps the in-memory copy when the save could not reach storage', () => {
    rememberUpgradeIntent('header_pricing');
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new Error('QuotaExceededError'); };
    try {
      rememberUpgradeIntent('bf_banner');
    } finally {
      Storage.prototype.setItem = original;
    }
    expect(peekUpgradeIntent()?.hookId).toBe('bf_banner');
  });

  it('only keeps intents from upgrade surfaces; a plain sign-in forgets an earlier one', () => {
    for (const hook of ['header_signin', 'settings_signin', 'template_use', 'mcp_oauth', 'assets_empty'] as const) {
      rememberUpgradeIntent('header_pricing');
      rememberUpgradeIntent(hook);
      expect(peekUpgradeIntent()).toBeNull();
      expect(localStorage.getItem(UPGRADE_RESUME_KEY)).toBeNull();
    }
    localStorage.setItem(UPGRADE_RESUME_KEY, JSON.stringify({ hookId: 'header_signin', savedAt: Date.now() }));
    expect(peekUpgradeIntent()).toBeNull();
  });

  it('waits while signed out, and drops when signed in but the plan cannot be known', () => {
    rememberUpgradeIntent('header_pricing');
    const intent = peekUpgradeIntent()!;
    expect(decideUpgradeResume(null, intent).action).toBe('wait');
    expect(decideUpgradeResume({ state: 'signed-out', consoleUrl: '', authMode: 'oidc' } as CloudAccountSummary, intent).action).toBe('wait');
    expect(decideUpgradeResume(account(undefined), intent).action).toBe('drop');
    expect(decideUpgradeResume(account('cloud'), intent).action).toBe('drop');
    expect(decideUpgradeResume(account('unknown'), intent).action).toBe('drop');
    expect(decideUpgradeResume(account('free', { billingUnavailable: true }), intent).action).toBe('drop');
  });

  it('resumes the upgrade modal for Free and Go with a fresh entry id, and drops it for Plus and above', () => {
    rememberUpgradeIntent('agent_media_gate', { gateReason: 'guest_signin' });
    const intent = peekUpgradeIntent()!;
    const free = decideUpgradeResume(account('Free'), intent);
    expect(free.action).toBe('resume');
    if (free.action !== 'resume') return;
    expect(free.request).toMatchObject({ mode: 'upgrade', hookId: 'agent_media_gate', attribution: { gateReason: 'resumed_after_signin', userPlan: 'free' } });
    expect(free.request.entryId).toMatch(/^[0-9a-f-]{36}$/);
    expect(decideUpgradeResume(account('go'), intent).action).toBe('resume');
    expect(decideUpgradeResume(account('plus'), intent).action).toBe('drop');
    expect(decideUpgradeResume(account('max'), intent).action).toBe('drop');
  });

  it('keeps the original entry id for the plans dialog and ignores a malformed one', () => {
    const entryId = '11111111-2222-4333-8444-555555555555';
    rememberUpgradeIntent('bf_banner', undefined, { entryId, now: 1_000 });
    expect(peekUpgradeIntent(2_000)?.entryId).toBe(entryId);
    const resumed = decideUpgradeResume(account('free'), peekUpgradeIntent(2_000)!);
    expect(resumed.action === 'resume' && resumed.request.entryId).toBe(entryId);
    rememberUpgradeIntent('bf_banner', undefined, { entryId: 'javascript:alert(1)' });
    expect(peekUpgradeIntent()?.entryId).toBeUndefined();
  });
});

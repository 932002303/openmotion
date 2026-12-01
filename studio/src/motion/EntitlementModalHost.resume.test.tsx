// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntitlementModalHost } from './EntitlementModalHost';
import { consumeExternalCheckoutPending } from './entitlementModalBus';
import { clearUpgradeIntent, peekUpgradeIntent, rememberUpgradeIntent } from './upgradeResume';

const state = vi.hoisted(() => ({ account: null as null | Record<string, unknown> }));

vi.mock('./AccountSettings', () => ({ useAccountSummary: () => ({ account: state.account }) }));
vi.mock('./gatewayClient', () => ({ gatewayRequest: vi.fn() }));
vi.mock('./useProviderDirectory', () => ({ notifyProvidersChanged: vi.fn() }));
const mocks = vi.hoisted(() => ({ open: vi.fn<(url: string) => Promise<string>>(async () => 'same_tab'), trackMotion: vi.fn() }));
vi.mock('./upgradeResumePlans', async importOriginal => ({
  ...(await importOriginal<typeof import('./upgradeResumePlans')>()),
  openResumePlans: (url: string) => mocks.open(url),
}));
vi.mock('./tracking', () => ({ trackMotion: mocks.trackMotion }));
vi.mock('./EntitlementPromoModal', () => ({
  EntitlementPromoModal: (props: { mode: string; hookId: string; entryId?: string; attribution?: { gateReason?: string; userPlan?: string } }) => (
    <div data-testid="modal" data-mode={props.mode} data-hook={props.hookId} data-entry={props.entryId}
      data-reason={props.attribution?.gateReason} data-plan={props.attribution?.userPlan} />
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  state.account = null;
  clearUpgradeIntent();
  consumeExternalCheckoutPending();
  mocks.open.mockReset().mockImplementation(async () => 'same_tab');
  mocks.trackMotion.mockReset();
});

async function render() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<EntitlementModalHost />); });
}
async function signIn(plan: string) {
  state.account = { state: 'signed-in', plan, consoleUrl: 'https://open-design.ai/cloud', authMode: 'oidc' };
  await act(async () => { root!.render(<EntitlementModalHost />); await new Promise(r => setTimeout(r, 0)); });
}

describe('EntitlementModalHost resumes the upgrade step after sign-in', () => {
  it('opens the plans dialog with the original entry id when a guest comes back on Free', async () => {
    const entryId = '11111111-2222-4333-8444-555555555555';
    rememberUpgradeIntent('header_pricing', undefined, { entryId });
    state.account = { state: 'signed-out', consoleUrl: '', authMode: 'oidc' };
    await render();
    expect(mocks.open).not.toHaveBeenCalled();

    await signIn('free');
    expect(mocks.open).toHaveBeenCalledTimes(1);
    const url = new URL(mocks.open.mock.calls[0][0]);
    expect(url.searchParams.get('billing')).toBe('plan');
    expect(url.searchParams.get('od_entry_id')).toBe(entryId);
    expect(url.searchParams.get('utm_source')).toBe('openmotion');
    expect(url.searchParams.get('utm_medium')).toBe('header');
    expect(url.searchParams.get('utm_content')).toBe('signin_resume');
    expect(url.searchParams.get('interval')).toBe('monthly');
    expect(document.querySelector('[data-testid="modal"]')).toBeNull();
    expect(peekUpgradeIntent()).toBeNull();
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    expect(mocks.trackMotion).toHaveBeenCalledWith('upgrade_resume_open', expect.objectContaining({
      hook_id: 'header_pricing', entry_id: entryId, destination: 'plans_dialog', delivery: 'same_tab', billing_interval: 'monthly',
      gate_reason: 'resumed_after_signin', user_plan: 'free',
    }));
    // The plans dialog left the app, so the next focus refreshes the plan for this upgrade.
    expect(consumeExternalCheckoutPending()).toMatchObject({ hookId: 'header_pricing', entryId });
  });

  it('names the gate surface for a blocked Agent media sign-in on Go', async () => {
    rememberUpgradeIntent('agent_media_gate', { gateReason: 'guest_signin' });
    await render();
    await signIn('go');
    const url = new URL(mocks.open.mock.calls[0][0]);
    expect(url.searchParams.get('utm_medium')).toBe('agent_gate');
    expect(url.searchParams.get('od_entry_id')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('falls back to the upgrade modal when the plans dialog cannot open', async () => {
    mocks.open.mockImplementation(async () => 'popup_blocked');
    rememberUpgradeIntent('studio_generate', { modality: 'video' });
    await render();
    await signIn('free');
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    const modal = document.querySelector<HTMLElement>('[data-testid="modal"]');
    expect(modal?.dataset).toMatchObject({ mode: 'upgrade', hook: 'studio_generate', reason: 'resumed_after_signin', plan: 'free' });
    expect(mocks.trackMotion).toHaveBeenCalledWith('upgrade_resume_open', expect.objectContaining({ destination: 'upgrade_modal', delivery: 'popup_blocked' }));
    // Nothing left the app, so no checkout-return refresh is pending for the next focus.
    expect(consumeExternalCheckoutPending()).toBeNull();
  });

  it('shows nothing and forgets the intent when the account is already Plus', async () => {
    rememberUpgradeIntent('bf_banner');
    await render();
    await signIn('plus');
    expect(document.querySelector('[data-testid="modal"]')).toBeNull();
    expect(mocks.open).not.toHaveBeenCalled();
    expect(peekUpgradeIntent()).toBeNull();
  });

  it('does nothing after a plain sign-in without a saved intent', async () => {
    await render();
    await signIn('free');
    expect(document.querySelector('[data-testid="modal"]')).toBeNull();
    expect(mocks.open).not.toHaveBeenCalled();
  });
});

// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntitlementModalHost } from './EntitlementModalHost';
import { clearUpgradeIntent, peekUpgradeIntent, rememberUpgradeIntent } from './upgradeResume';

const state = vi.hoisted(() => ({ account: null as null | Record<string, unknown> }));

vi.mock('./AccountSettings', () => ({ useAccountSummary: () => ({ account: state.account }) }));
vi.mock('./gatewayClient', () => ({ gatewayRequest: vi.fn() }));
vi.mock('./useProviderDirectory', () => ({ notifyProvidersChanged: vi.fn() }));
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
  it('opens the upgrade modal for the same surface when a guest comes back on Free', async () => {
    rememberUpgradeIntent('studio_generate', { modality: 'video' });
    state.account = { state: 'signed-out', consoleUrl: '', authMode: 'oidc' };
    await render();
    expect(document.querySelector('[data-testid="modal"]')).toBeNull();

    await signIn('free');
    const modal = document.querySelector<HTMLElement>('[data-testid="modal"]');
    expect(modal?.dataset).toMatchObject({ mode: 'upgrade', hook: 'studio_generate', reason: 'resumed_after_signin', plan: 'free' });
    expect(modal?.dataset.entry).toMatch(/^[0-9a-f-]{36}$/);
    expect(peekUpgradeIntent()).toBeNull();
  });

  it('shows nothing and forgets the intent when the account is already Plus', async () => {
    rememberUpgradeIntent('bf_banner');
    await render();
    await signIn('plus');
    expect(document.querySelector('[data-testid="modal"]')).toBeNull();
    expect(peekUpgradeIntent()).toBeNull();
  });

  it('does nothing without a saved intent', async () => {
    await render();
    await signIn('free');
    expect(document.querySelector('[data-testid="modal"]')).toBeNull();
  });
});

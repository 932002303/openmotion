// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { ModelSettingsSignInGuide } from './ModelSettings';
import { clearUpgradeIntent, peekUpgradeIntent, rememberUpgradeIntent } from './upgradeResume';

const bus = vi.hoisted(() => ({ open: vi.fn(), desktop: false, desktopLogin: vi.fn(async () => ({ ok: true })) }));
vi.mock('./entitlementModalBus', async importOriginal => ({
  ...(await importOriginal<typeof import('./entitlementModalBus')>()),
  useCloudWebMode: () => true,
  hasEntitlementModalListeners: () => true,
  openEntitlementModal: bus.open,
}));
vi.mock('../utils/platformHost', async importOriginal => ({
  ...(await importOriginal<typeof import('../utils/platformHost')>()),
  isDesktopApp: () => bus.desktop,
  startDesktopBrowserLogin: bus.desktopLogin,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  bus.open.mockReset();
  bus.desktopLogin.mockClear();
  bus.desktop = false;
  clearUpgradeIntent();
  window.history.replaceState(null, '', '/');
});

async function clickSignIn(search: string) {
  window.history.replaceState(null, '', `/settings/models${search}`);
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<I18nProvider initialLocale="en"><ModelSettingsSignInGuide /></I18nProvider>));
  act(() => document.querySelector<HTMLButtonElement>('[data-guest-auth-guide] button[data-primary]')!.click());
}

it('opens the Agent media sign-in as an upgrade surface so the upgrade step resumes after sign-in', async () => {
  await clickSignIn('?entry_from=agent_media_signed_out');
  expect(bus.open).toHaveBeenCalledWith({ mode: 'guest', hookId: 'agent_media_gate', attribution: { gateReason: 'guest_signin' } });
});

it('keeps a plain settings sign-in as settings_signin', async () => {
  await clickSignIn('');
  expect(bus.open).toHaveBeenCalledWith({ mode: 'guest', hookId: 'settings_signin' });
});

it('on the direct (desktop) sign-in, keeps the Agent media intent and makes a plain sign-in forget an earlier one', async () => {
  bus.desktop = true;
  await clickSignIn('?entry_from=agent_media_upgrade_free');
  expect(bus.desktopLogin).toHaveBeenCalledTimes(1);
  expect(peekUpgradeIntent()?.hookId).toBe('agent_media_gate');
  act(() => root?.unmount());
  document.body.innerHTML = '';

  rememberUpgradeIntent('header_pricing');
  await clickSignIn('');
  expect(bus.desktopLogin).toHaveBeenCalledTimes(2);
  expect(peekUpgradeIntent()).toBeNull();
});

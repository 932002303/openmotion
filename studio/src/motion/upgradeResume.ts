import type { CloudAccountSummary } from './AccountSettings';
import { newCampaignEntryId } from './campaignAttribution';
import { isEntitlementHookId } from '../../../shared/entitlement-hooks';
import {
  type EntitlementAttributionContext,
  type EntitlementHookId,
  type EntitlementModalRequest,
} from './entitlementModalBus';

/**
 * Upgrade intent carried across sign-in.
 *
 * A guest who meets an upgrade surface (a blocked generation, the Agent media gate, header Pricing or the Black Friday
 * banner) has to sign in first. Sign-in leaves the page (web OIDC redirect) or hands off to the system browser (desktop),
 * and before this module the upgrade step was dropped once the guest came back signed in, so many never reached an
 * upgrade entry again. The intent is saved when the guest starts signing in and, when the account comes back on Free or Go, the
 * upgrade modal is shown once for the same surface. Plus and above, or an expired intent, drop it silently.
 *
 * Stored in localStorage (not sessionStorage) so a desktop sign-in that finishes in the system browser still finds it.
 * Only the hook id, the gate attribution and a timestamp are stored — no account, prompt or device data.
 */
export const UPGRADE_RESUME_KEY = 'openmotion.upgrade-resume.v1';
export const UPGRADE_RESUME_TTL_MS = 30 * 60_000;

/**
 * Surfaces whose sign-in should continue to the upgrade step. Other guest sign-ins (header or settings sign-in, template
 * use, MCP, assets) are plain sign-ins: starting one replaces any saved intent, so it never reopens an upgrade modal.
 */
export const RESUMABLE_UPGRADE_HOOKS: ReadonlySet<EntitlementHookId> = new Set<EntitlementHookId>([
  'studio_generate',
  'studio_free_gate',
  'studio_res_gate',
  'model_picker_upgrade',
  'template_prep_ai_media',
  'agent_media_gate',
  'header_pricing',
  'bf_banner',
  'bf_hero',
  'bf_hub',
]);

export interface UpgradeResumeIntent {
  readonly hookId: EntitlementHookId;
  readonly attribution?: EntitlementAttributionContext;
  /** The entry id of the upgrade click that sent the guest to sign in, reused as `od_entry_id` on the plans dialog. */
  readonly entryId?: string;
  readonly savedAt: number;
}

const ENTRY_ID_PATTERN = /^(?:[a-z]+-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let inMemoryIntent: UpgradeResumeIntent | null = null;
// True when the last save could not reach storage (quota, privacy mode); then the in-memory copy is the only record.
let storageWriteFailed = false;

/** Agent media gate entries (`entry_from`) whose sign-in should continue to the upgrade step: media needs Plus or above. */
const AGENT_MEDIA_UPGRADE_ENTRIES: ReadonlySet<string> = new Set(['agent_media_signed_out', 'agent_media_upgrade_free', 'agent_media_upgrade_go']);

export function isAgentMediaUpgradeEntry(entry: string | null | undefined): boolean {
  return Boolean(entry && AGENT_MEDIA_UPGRADE_ENTRIES.has(entry));
}

export function rememberUpgradeIntent(
  hookId: EntitlementHookId,
  attribution?: EntitlementAttributionContext,
  options: number | { now?: number; entryId?: string } = {},
): void {
  const { now = Date.now(), entryId } = typeof options === 'number' ? { now: options, entryId: undefined } : options;
  // The latest sign-in start decides: a plain sign-in forgets an earlier upgrade intent instead of inheriting it.
  if (!RESUMABLE_UPGRADE_HOOKS.has(hookId)) {
    clearUpgradeIntent();
    return;
  }
  const intent: UpgradeResumeIntent = {
    hookId,
    attribution: { ...attribution, gateReason: attribution?.gateReason ?? 'guest_signin' },
    ...(entryId && ENTRY_ID_PATTERN.test(entryId) ? { entryId } : {}),
    savedAt: now,
  };
  inMemoryIntent = intent;
  try {
    window.localStorage.setItem(UPGRADE_RESUME_KEY, JSON.stringify(intent));
    storageWriteFailed = false;
  } catch {
    // The in-memory copy still covers an in-page sign-in.
    storageWriteFailed = true;
  }
}

export function clearUpgradeIntent(): void {
  inMemoryIntent = null;
  storageWriteFailed = false;
  try {
    window.localStorage.removeItem(UPGRADE_RESUME_KEY);
  } catch {
    // Nothing to clear.
  }
}

function parseIntent(raw: string | null): UpgradeResumeIntent | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<UpgradeResumeIntent>;
    if (typeof value?.hookId !== 'string' || !isEntitlementHookId(value.hookId) || !RESUMABLE_UPGRADE_HOOKS.has(value.hookId)) return null;
    if (typeof value.savedAt !== 'number' || !Number.isFinite(value.savedAt)) return null;
    const attribution = value.attribution && typeof value.attribution === 'object' ? value.attribution : undefined;
    const entryId = typeof value.entryId === 'string' && ENTRY_ID_PATTERN.test(value.entryId) ? value.entryId : undefined;
    return { hookId: value.hookId, attribution, ...(entryId ? { entryId } : {}), savedAt: value.savedAt };
  } catch {
    return null;
  }
}

/** The saved intent, or null when none is saved or it is older than the TTL (an expired one is removed). */
export function peekUpgradeIntent(now = Date.now()): UpgradeResumeIntent | null {
  let intent: UpgradeResumeIntent | null;
  try {
    // Storage is the shared source of truth: another window may have cleared it (e.g. One Tap sent the account to Pricing).
    // ...unless the latest save never reached storage, in which case the in-memory copy is newer than anything stored.
    intent = storageWriteFailed ? inMemoryIntent : parseIntent(window.localStorage.getItem(UPGRADE_RESUME_KEY));
  } catch {
    // Storage unavailable: fall back to the in-memory copy.
    intent = inMemoryIntent;
  }
  if (!intent) return null;
  if (now - intent.savedAt > UPGRADE_RESUME_TTL_MS || now < intent.savedAt - 60_000) {
    clearUpgradeIntent();
    return null;
  }
  return intent;
}

export type UpgradeResumeDecision =
  | { action: 'wait' }
  | { action: 'drop' }
  | { action: 'resume'; request: EntitlementModalRequest };

/**
 * What to do with a saved intent for the current account:
 * - not signed in yet -> wait;
 * - signed in but the plan is not known (billing unavailable) -> drop: the modal must not appear later, out of context,
 *   when the account happens to be refetched;
 * - signed in on Free or Go -> resume for the same surface, reported with gate_reason `resumed_after_signin` so it is
 *   never counted as a real plan gate or a guest prompt. The host opens the plans dialog directly
 *   (upgradeResumePlans.ts) and keeps the upgrade modal only as the fallback. The entry id is the one of the original
 *   upgrade click when it was saved, so the plans dialog and checkout join that click; otherwise a fresh one;
 * - signed in on Plus or above -> drop (nothing to upgrade to from this surface).
 */
export function decideUpgradeResume(
  account: CloudAccountSummary | null | undefined,
  intent: UpgradeResumeIntent,
): UpgradeResumeDecision {
  if (!account || account.state !== 'signed-in') return { action: 'wait' };
  const plan = account.plan?.trim().toLowerCase();
  if (account.billingUnavailable || !plan || plan === 'cloud' || plan === 'unknown') return { action: 'drop' };
  if (plan !== 'free' && plan !== 'go') return { action: 'drop' };
  return {
    action: 'resume',
    request: {
      mode: 'upgrade',
      hookId: intent.hookId,
      entryId: intent.entryId ?? newCampaignEntryId(),
      attribution: { ...intent.attribution, gateReason: 'resumed_after_signin', userPlan: plan },
    },
  };
}

/** Test hook. */
export function resetUpgradeResumeForTest(): void {
  inMemoryIntent = null;
  storageWriteFailed = false;
}

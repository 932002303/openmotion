import type { CloudAccountSummary } from './AccountSettings';
import { campaignPlansHref, canOpenPlansDirectly, type CampaignEntrySource } from './campaignAttribution';
import type { EntitlementHookId, EntitlementModalRequest } from './entitlementModalBus';
import { isDesktopApp, openBillingAndRefreshOnFocus } from '../utils/platformHost';

/**
 * After a guest signs in from an upgrade surface and the account comes back on Free or Go, open the OpenDesign plans
 * dialog (`/dashboard?billing=plan`) directly instead of reopening the in-app upgrade modal. The plans dialog reaches
 * checkout far more often than public Pricing or another click on the in-app modal, so the step the guest left for
 * sign-in continues where it would have ended anyway.
 *
 * The address is built by `campaignPlansHref` (the same builder signed-in upgrade clicks use) and only adds:
 * - `utm_medium` naming the surface for gate hooks that have no campaign source of their own;
 * - `utm_content=signin_resume` so the plans visit can be told apart from a direct signed-in click;
 * - `interval=monthly`: plugin buyers convert better on monthly, and the plans dialog preselects it when supported.
 */

const HOOK_SOURCE: Partial<Record<EntitlementHookId, CampaignEntrySource>> = {
  header_pricing: 'openmotion_header_pricing',
  bf_banner: 'openmotion_bf_banner',
  bf_hero: 'openmotion_bf_hero',
  bf_hub: 'openmotion_bf_hub',
};

/** `utm_medium` for hooks without a campaign source: the generation gates and the Agent media gate. */
function gateMedium(hookId: EntitlementHookId): string {
  return hookId === 'agent_media_gate' ? 'agent_gate' : 'entitlement_gate';
}

export const SIGNIN_RESUME_UTM_CONTENT = 'signin_resume';
export const SIGNIN_RESUME_INTERVAL = 'monthly';

export function resumePlansHref(account: CloudAccountSummary, request: EntitlementModalRequest, options: { desktop?: boolean; at?: Date } = {}): string {
  const source = HOOK_SOURCE[request.hookId];
  const entryId = request.entryId ?? crypto.randomUUID();
  const url = new URL(campaignPlansHref(source ?? 'openmotion_header_pricing', entryId, account, options));
  if (!source) url.searchParams.set('utm_medium', gateMedium(request.hookId));
  url.searchParams.set('utm_content', SIGNIN_RESUME_UTM_CONTENT);
  url.searchParams.set('interval', SIGNIN_RESUME_INTERVAL);
  return url.href;
}

/** `unavailable`: the account cannot open the plans dialog (dev sign-in), so the upgrade modal is shown instead. */
export type ResumePlansDelivery = 'same_tab' | 'external' | 'new_tab' | 'popup_blocked' | 'unavailable';

/**
 * Open the plans dialog without a user gesture.
 * - Desktop app: the system browser (no popup blocker), refreshing the plan when the window regains focus.
 * - Top-level browser tab: navigate this tab, as Pricing links do, so Back returns to OpenMotion.
 * - Embedded iframe: a new tab; when the browser blocks it the caller falls back to the in-app upgrade modal.
 */
export async function openResumePlans(url: string): Promise<ResumePlansDelivery> {
  if (isDesktopApp()) {
    try {
      const { opened } = await openBillingAndRefreshOnFocus(url);
      return opened ? 'external' : 'popup_blocked';
    } catch {
      // The system browser could not be started: keep the upgrade step in-app instead.
      return 'popup_blocked';
    }
  }
  if (window.parent === window) {
    window.location.assign(url);
    return 'same_tab';
  }
  const page = window.open(url, '_blank');
  if (!page) return 'popup_blocked';
  page.opener = null;
  return 'new_tab';
}

/** Whether the resumed upgrade step can go straight to the plans dialog for this account. */
export function canResumeToPlans(account: CloudAccountSummary | null | undefined): account is CloudAccountSummary {
  return canOpenPlansDirectly(account);
}

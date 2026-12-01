/** What the account page promises about multimodal generation, and the optional campaign shown beside it. */
export const MULTIMODAL_CAPABILITIES = [
  { icon: 'image-line', label: 'Images' },
  { icon: 'film-line', label: 'Video' },
  { icon: 'voiceprint-line', label: 'Voiceover' },
  { icon: 'music-2-line', label: 'Music' },
] as const;

export type AccountOffer = { title: string; detail?: string; startsAt: string; endsAt?: string };

/**
 * The note beside the sign-in and upgrade guides: the lowest price that includes multimodal generation. Plus is the
 * lowest plan with image, video and audio models (Free and Go have none), and its standing annual price is $168 a
 * year, $14 a month billed yearly (open-design.ai/pricing, read 2026-11-21; Pro $840, Max $1,680 a year). No price is delivered to
 * Studio by Prism or AMR, so update this copy in settings-ui.json for every locale when that price changes. A
 * time-limited campaign sets `endsAt`.
 */
export const ACCOUNT_OFFER: AccountOffer | null = {
  title: 'Multimodal from $14/mo',
  startsAt: '2026-11-19T00:00:00Z',
};

export const DEFAULT_CONSOLE_URL = 'https://open-design.ai';
export const DEFAULT_CONSOLE_PLAN_URL = 'https://open-design.ai/cloud/dashboard?billing=plan';

/**
 * The console plans dialog (`<console>/dashboard?billing=plan`) for a configured console address (server default
 * `https://open-design.ai/cloud`). An address already ending in `/dashboard` is kept; any other gets `/dashboard`. A
 * missing or unusable address, or the bare production host, falls back to `https://open-design.ai/cloud/dashboard`.
 */
export function consolePlansUrl(consoleUrl?: string | null): URL {
  if (consoleUrl) {
    try {
      const parsed = new URL(consoleUrl);
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password) {
        const cleanPath = parsed.pathname.replace(/\/+$/, '');
        // The bare production host means the default console; any other configured base is used as given.
        if (!cleanPath && parsed.origin === DEFAULT_CONSOLE_URL) return new URL(DEFAULT_CONSOLE_PLAN_URL);
        const dashboardPath = cleanPath.endsWith('/dashboard') ? cleanPath : `${cleanPath}/dashboard`;
        const out = new URL(dashboardPath, parsed.origin);
        out.searchParams.set('billing', 'plan');
        return out;
      }
    } catch {
      // Fall back to the production console below.
    }
  }
  return new URL(DEFAULT_CONSOLE_PLAN_URL);
}

/** How a same-origin `/auth/upgrade-handoff` address is bound: where it lands and which account it expects. */
export type UpgradeHandoffBinding = {
  targetPath?: string;
  requireAuth?: boolean;
  expectedAppUserId?: string | null;
};

/**
 * The same-origin `/auth/upgrade-handoff` address that carries `params` to `targetPath` on the console or website. The
 * server forwards only `billing`, `od_*` and `utm_*` (`src/auth/routes.ts`). Absolute on this page's origin; relative
 * outside a browser.
 */
export function upgradeHandoffHref(binding: UpgradeHandoffBinding, params: URLSearchParams): string {
  const out = new URLSearchParams();
  if (binding.targetPath) out.set('targetPath', binding.targetPath);
  if (binding.requireAuth) {
    out.set('requireAuth', '1');
    if (binding.expectedAppUserId) out.set('expectedAppUserId', binding.expectedAppUserId);
  }
  for (const [key, value] of params.entries()) out.set(key, value);
  const relative = `/auth/upgrade-handoff?${out.toString()}`;
  const baseOrigin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  return baseOrigin ? new URL(relative, baseOrigin).href : relative;
}

/**
 * The plans dialog address with `params` (attribution), directly on the console or through the upgrade handoff. Every
 * plans entry builds its address here so a change to the handoff contract reaches all of them.
 */
export function consolePlansHref(
  consoleUrl: string | null | undefined,
  params: URLSearchParams,
  handoff?: UpgradeHandoffBinding | null,
): string {
  const query = new URLSearchParams({ billing: 'plan' });
  for (const [key, value] of params.entries()) query.set(key, value);
  if (handoff) return upgradeHandoffHref(handoff, query);
  const url = consolePlansUrl(consoleUrl);
  for (const [key, value] of query.entries()) url.searchParams.set(key, value);
  return url.href;
}

export function buildSubscriptionUrl(
  consoleUrl?: string | null,
  entrySource = 'openmotion_manage_subscription',
  options?: {
    useUpgradeHandoff?: boolean;
    targetPath?: string;
    requireAuth?: boolean;
    expectedAppUserId?: string | null;
  },
): string {
  const params = new URLSearchParams({
    od_origin: 'openmotion',
    od_entry_source: entrySource,
    od_entry_id: crypto.randomUUID(),
    od_entry_at: new Date().toISOString(),
  });
  return consolePlansHref(consoleUrl, params, options?.useUpgradeHandoff ? options : null);
}

/**
 * The `od_entry_id` carried by a subscription address from `buildSubscriptionUrl` (direct or through the upgrade handoff).
 * Every call mints a fresh id, so a click reports the id of the address it actually opens as `entry_id`; that joins the
 * OpenMotion click to the Pricing visit and payment AMR attributes to it.
 */
export function subscriptionEntryId(href: string | null | undefined): string | undefined {
  if (!href) return undefined;
  try {
    return new URL(href, DEFAULT_CONSOLE_URL).searchParams.get('od_entry_id') || undefined;
  } catch {
    return undefined;
  }
}

export function activeAccountOffer(now = Date.now(), offer = ACCOUNT_OFFER) {
  if (!offer || now < Date.parse(offer.startsAt)) return null;
  return offer.endsAt === undefined || now <= Date.parse(offer.endsAt) ? offer : null;
}

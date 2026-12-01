import { useEffect, useState, type CSSProperties, type MouseEvent } from 'react';
import { Button } from 'open-design-ui/button';
import { isDesktopApp, openBillingAndRefreshOnFocus } from '../utils/platformHost';
import { useI18n } from '../i18n/I18n';
import flameArtUrl from './bf-dusk-flame.jpg';
import styles from './BlackFridayTopBanner.module.css';
import { BLACK_FRIDAY_CAMPAIGN, COUNTDOWN_CYCLE_SECONDS, blackFridayActive, campaignPricingUrl, campaignUpgradeHref, newCampaignEntryId, pricingLinkTargetProps, readBlackFridayCountdown, upgradeDestination } from './campaignAttribution';
import { markExternalCheckoutPending } from './entitlementModalBus';
import type { CreativePage } from './exploreTracking';
import { trackMotion } from './tracking';
import { useAccountSummary } from './AccountSettings';
import { rememberUpgradeIntent } from './upgradeResume';

export { COUNTDOWN_CYCLE_SECONDS, readBlackFridayCountdown };

// One impression per page load: the banner remounts when the workspace frame does, which is not a new view.
let impressionReported = false;
/** Test hook: start a fresh page load. */
export function resetBlackFridayImpression() { impressionReported = false; }

/** `onClose` is the visitor's dismissal; `onExpire` hides the banner when the campaign window ends while the page is open. */
export function BlackFridayTopBanner({ onClose, onExpire, trackingPage }: { onClose: () => void; onExpire?: () => void; trackingPage: CreativePage }) {
  const { locale, t } = useI18n();
  const { account } = useAccountSummary({ eager: false });
  const [time, setTime] = useState(() => readBlackFridayCountdown());

  // The link's entry id is reported with the click and replaced afterwards, so each click is its own Pricing entry.
  const [entryId, setEntryId] = useState(newCampaignEntryId);
  useEffect(() => {
    if (impressionReported) return;
    impressionReported = true;
    void trackMotion('surface_view', { page_name: trackingPage, area: 'campaign_banner', element: 'banner', campaign_id: BLACK_FRIDAY_CAMPAIGN, hook_id: 'bf_banner' });
  }, [trackingPage]);

  useEffect(() => {
    let timer: number | undefined;
    const stopTimer = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    const tick = () => {
      if (document.hidden) {
        stopTimer();
        return;
      }
      if (!blackFridayActive()) {
        stopTimer();
        onExpire?.();
        return;
      }
      setTime(readBlackFridayCountdown());
      if (timer === undefined) {
        timer = window.setInterval(tick, 1000);
      }
    };
    if (!document.hidden) {
      timer = window.setInterval(tick, 1000);
    }
    document.addEventListener('visibilitychange', tick);
    return () => {
      stopTimer();
      document.removeEventListener('visibilitychange', tick);
    };
  }, [onExpire]);

  const upgradeHref = (id: string) => campaignUpgradeHref('openmotion_bf_banner', id, account, () => campaignPricingUrl(locale, 'openmotion_bf_banner', id));
  const pricingHref = upgradeHref(entryId);
  const method = (event: MouseEvent) => event.detail === 0 ? 'keyboard' as const : 'pointer' as const;
  function claimOffer(event: MouseEvent<HTMLAnchorElement>) {
    markExternalCheckoutPending('bf_banner', entryId);
    // A guest sees the offer on Pricing but buys only after signing in; keep the upgrade step for when they do.
    if (account?.state === 'signed-out') rememberUpgradeIntent('bf_banner', undefined, { entryId });
    // Stamp the click time on the address the browser is about to open, then replace the id for the next click.
    const targetUrl = upgradeHref(entryId);
    void trackMotion('ui_click', { page_name: trackingPage, area: 'campaign_banner', element: 'claim_offer', campaign_id: BLACK_FRIDAY_CAMPAIGN, entry_id: entryId, hook_id: 'bf_banner', destination: upgradeDestination(targetUrl), interaction_method: method(event) });
    event.currentTarget.href = targetUrl;
    window.setTimeout(() => setEntryId(newCampaignEntryId()), 0);
    if (isDesktopApp() && (event.button === 0 || event.button === 1)) {
      event.preventDefault();
      void openBillingAndRefreshOnFocus(targetUrl);
    }
  }
  function close(event: MouseEvent) {
    void trackMotion('ui_click', { page_name: trackingPage, area: 'campaign_banner', element: 'close_banner', campaign_id: BLACK_FRIDAY_CAMPAIGN, interaction_method: method(event) });
    onClose();
  }
  const bannerStyle = {
    '--bf-flame-art': `url("${flameArtUrl}")`,
  } as CSSProperties;

  const copy = {
    aria: t('Black Friday campaign banner'),
    timerLabel: t('Ends in'),
    offerBefore: t('Black Friday lowest of the year! '),
    offerHighlight: t('Unlimited Seedream 5.5, DeepSeek v4.1 Flash & more'),
    offerAfter: t(' · Up to 50% off'),
    bfCta: t('Claim offer'),
    closeLabel: t('Close campaign banner'),
  };

  return (
    <aside className={styles.banner} aria-label={copy.aria} style={bannerStyle}>
      <div className={styles.content}>
        <div className={styles.countdown} role="timer" aria-live="off">
          <span className={styles.timerLabel}>{copy.timerLabel}</span>
          <time className={styles.timer} dateTime={time.datetime}>
            <span className={styles.timerSeg}>{time.hours}</span>
            <span className={styles.timerSep} aria-hidden="true">:</span>
            <span className={styles.timerSeg}>{time.minutes}</span>
            <span className={styles.timerSep} aria-hidden="true">:</span>
            <span className={styles.timerSeg}>{time.seconds}</span>
          </time>
        </div>
        <p className={styles.offer}>
          {copy.offerBefore}
          <b>{copy.offerHighlight}</b>
          {copy.offerAfter}
        </p>
        <a className={styles.cta} href={pricingHref} {...pricingLinkTargetProps()} onClick={claimOffer} onAuxClick={event => { if (event.button === 1) claimOffer(event); }}>
          {copy.bfCta}
        </a>
      </div>

      <Button variant="plain" className={styles.close} type="button" aria-label={copy.closeLabel} onClick={close}>
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="m5 5 10 10M15 5 5 15" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </Button>
    </aside>
  );
}

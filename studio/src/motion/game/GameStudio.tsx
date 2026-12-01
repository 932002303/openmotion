import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { gameGenres, gameSettings, gameStyles, type GameCard, type GameCreated, type GameGenre, type GameSetting, type GameStyle } from '../../../../shared/game-contract';
import { preservePresentation } from '../../../../shared/workspace-url';
import { StudioToastViewport } from '../../components/StudioToastViewport';
import { Tooltip } from '../../components/ui/Tooltip';
import { useToast } from '../../hooks/useToast';
import { useI18n, useRouteDocumentTitle } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { useCloudFeatureEnabled } from '../../utils/cloudFeatures';
import { copyTextToClipboard } from '../../utils/clipboard';
import { WorkspaceBack } from '../WorkspaceBack';
import { MotionIcon } from '../icons';
import { isDeferredP2Error } from '../p2Deferred';
import { projectHref } from '../workspaceRouting';
import { GameAgentLaunchModal, type GameAgentLaunchTarget } from './GameAgentLaunchModal';
import {
  bundledGames,
  communityBriefFor,
  communityGames,
  communityRemixPrompt,
  composeBrief,
  coverUrl,
  formatPlays,
  gameApi,
  gameSource,
  genreCovers,
  genreLabels,
  genrePlaceholders,
  getRuntimeGamePlayOrigin,
  isCrossOriginPlayableUrl,
  isLocalOnly,
  isTopEarningGame,
  playableUrl,
  rememberInstruction,
  settingCovers,
  settingLabels,
  storedInstruction,
  styleCovers,
  styleLabels,
  type GameCardWithMeta,
} from './gameCatalog';
import { reportOpenGameMcpGuideClick } from './gameTracking';
import './gameStudio.css';

type Menu = 'genre' | 'style' | 'setting';
type Sort = 'relevance' | 'plays' | 'newest';
type MarketCategory = GameGenre | 'all' | 'top-earning' | 'portrait';

const pending = (game: GameCard) => game.source === 'mine' && (game.status === 'draft' || game.status === 'building');

/**
 * Game Studio.
 * - Stage 1 Cloud mode (`cloudHostedGames === false`): opens the 288+ playable game market (274 official
 *   templates on an independent cookieless static playable domain + community showcases), provides a
 *   standalone "Connect Cloud MCP" header entry, and routes New Game & Remix directly into the unified
 *   multi-client local Agent launch modal with zero login/401/501 errors for guests.
 * - Stage 2 / Local mode (`cloudHostedGames === true`): restores My Games sidebar, reactions, favorites,
 *   and cloud/local draft creation behind a single feature flag.
 */
export function GameStudio({
  onExplore,
  onOpenMcp,
  onOpenAccountTokens,
  onOpenSuperAgent,
}: {
  onExplore: () => void;
  onOpenMcp: () => void;
  onOpenAccountTokens?: () => void;
  onOpenSuperAgent?: () => void;
}) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const cloudHostedGames = useCloudFeatureEnabled('cloudHostedGames');
  const [genre, setGenre] = useState<GameGenre | null>('shooter');
  const [style, setStyle] = useState<GameStyle | null>(null);
  const [setting, setSetting] = useState<GameSetting | null>(null);
  const [multiplayer, setMultiplayer] = useState(false);
  const [orientation, setOrientation] = useState<'landscape' | 'portrait'>('landscape');
  // Portrait games default to a playable ad; it is single-player, so it and Multiplayer switch each other off.
  const [playableAd, setPlayableAd] = useState(true);
  const adBuild = orientation === 'portrait' && playableAd;
  const [prompt, setPrompt] = useState('');
  const [menu, setMenu] = useState<Menu>('genre');
  const [submitting, setSubmitting] = useState(false);
  const [games, setGames] = useState<GameCardWithMeta[]>(bundledGames);
  const [playOrigin, setPlayOrigin] = useState<string | null>(() => getRuntimeGamePlayOrigin());
  const [offline, setOffline] = useState(false);
  const [deferred, setDeferred] = useState(false);
  const deferredRef = useRef(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<MarketCategory>('all');
  const [sort, setSort] = useState<Sort>('relevance');
  const [launchModal, setLaunchModal] = useState<GameAgentLaunchTarget | null>(null);

  // ?game=<id> opens that game's detail page directly.
  const [openId, setOpenIdState] = useState<string | null>(() => new URLSearchParams(location.search).get('game'));
  const setOpenId = (id: string | null) => {
    setOpenIdState(id);
    const url = new URL(location.href);
    if (id) url.searchParams.set('game', id); else url.searchParams.delete('game');
    history.replaceState(history.state, '', url);
  };

  const [scrolledUp, setScrolledUp] = useState(false);
  const [heroVisible, setHeroVisible] = useState(true);
  const hero = useRef<HTMLElement>(null);
  const [toggled, setToggled] = useState<boolean | null>(null);
  const [focused, setFocused] = useState(false);
  const root = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null);
  const expanded = toggled ?? (scrolledUp || focused);
  const notify = (message: string, tone: 'info' | 'error') => toast.showToast(message, tone);

  const statuses = useRef(new Map<string, GameCard['status']>());
  const loaded = useRef(false), openRef = useRef(openId);
  openRef.current = openId;

  const load = () => gameApi.catalog().then(catalog => {
    if (catalog.playOrigin) setPlayOrigin(catalog.playOrigin);
    if (cloudHostedGames && loaded.current) {
      const fresh = catalog.games.find(game => game.source === 'mine' && pending(game) && !statuses.current.has(game.id));
      if (fresh) {
        if (!openRef.current) setOpenId(fresh.id);
        else notify(t('Your Agent started {title}. Find it in My games.', { title: fresh.title }), 'info');
      }
    }
    loaded.current = true;
    if (cloudHostedGames) {
      for (const game of catalog.games) {
        const before = statuses.current.get(game.id);
        if (before && before !== game.status && game.source === 'mine') {
          if (game.status === 'published' || game.status === 'ready') notify(t('{title} is ready to play.', { title: game.title }), 'info');
          if (game.status === 'failed') notify(t('{title} could not be finished. Hand it to your Agent again.', { title: game.title }), 'error');
        }
        statuses.current.set(game.id, game.status);
      }
    }
    setGames(catalog.games);
    setOffline(false);
    setDeferred(false);
    deferredRef.current = false;
  }).catch((error: unknown) => {
    setGames(current => current.some(game => game.source === 'mine') ? current : bundledGames);
    if (isDeferredP2Error(error)) {
      deferredRef.current = true;
      // In Stage 1 (`!cloudHostedGames`), stay silently usable on bundled + community catalog with zero 501 banners.
      if (cloudHostedGames) setDeferred(true);
      setOffline(false);
      return;
    }
    if (cloudHostedGames) setOffline(true);
  });

  useEffect(() => { void load(); }, [cloudHostedGames]);

  // Only poll every 4 s when cloud/local hosted drafts are active; Stage 1 catalog is read-only static.
  useEffect(() => {
    if (!cloudHostedGames || deferred) return;
    const tick = () => { if (!deferredRef.current && document.visibilityState === 'visible') void load(); };
    const timer = setInterval(tick, 4000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [cloudHostedGames, deferred]);

  useEffect(() => {
    const scroller = root.current;
    if (!scroller) return;
    let last = scroller.scrollTop, settledAt = 0;
    const onScroll = () => {
      const top = scroller.scrollTop;
      if (performance.now() - settledAt < 250) { last = top; return; }
      if (top < last - 24) { setScrolledUp(true); settledAt = performance.now(); }
      else if (top > last + 24) { setScrolledUp(false); settledAt = performance.now(); }
      else return;
      if (Math.abs(top - last) > 6) setToggled(null);
      last = top;
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    const observer = new IntersectionObserver(([entry]) => { setHeroVisible(entry.isIntersecting); if (entry.isIntersecting) { setScrolledUp(false); setToggled(null); } }, { root: scroller, threshold: 0.15 });
    if (hero.current) observer.observe(hero.current);
    return () => { scroller.removeEventListener('scroll', onScroll); observer.disconnect(); };
  }, []);

  const update = (card: GameCardWithMeta) => setGames(list => list.map(game => game.id === card.id ? card : game));

  const brief = composeBrief({ prompt, genre, style, setting, multiplayer: cloudHostedGames ? multiplayer : false });
  const failure = (error: unknown) => isDeferredP2Error(error) || deferred
    ? t('Game Studio is coming in Phase 2.')
    : error instanceof TypeError || offline
      ? t('The local game service is not available. Update OpenMotion and try again.')
      : t('The game could not be created: {reason}', { reason: (error as Error).message });

  const started = (created: GameCreated) => {
    rememberInstruction(created.game.id, created.agentInstruction);
    statuses.current.set(created.game.id, created.game.status);
    setGames(list => [created.game, ...list.filter(game => game.id !== created.game.id)]);
    setOpenId(created.game.id);
  };

  const openStandaloneMcpModal = () => {
    reportOpenGameMcpGuideClick('studio_header');
    setLaunchModal({ kind: 'connect', entrySource: 'studio_header' });
  };

  const submit = async () => {
    if (!brief || submitting) return;
    // Stage 1: never call unlaunched cloud project creation API -> open unified multi-client launch modal directly.
    if (!cloudHostedGames) {
      setLaunchModal({
        kind: 'new-game',
        brief: prompt.trim() || brief,
        genre,
        style,
        setting,
        orientation,
        playableAd: adBuild,
      });
      return;
    }
    if (deferred) { notify(t('Game Studio is coming in Phase 2.'), 'info'); return; }
    setSubmitting(true);
    try { started(await gameApi.create({ prompt: prompt.trim() || brief, genre, style, setting, multiplayer, orientation, playableAd: adBuild })); setPrompt(''); }
    catch (error) {
      if (isDeferredP2Error(error)) { deferredRef.current = true; setDeferred(true); notify(t('Game Studio is coming in Phase 2.'), 'info'); }
      else notify(failure(error), 'error');
    }
    finally { setSubmitting(false); }
  };

  const remix = async (game: GameCardWithMeta) => {
    // Stage 1: open unified multi-client modal with official template ID or community inspiration remake prompt.
    if (!cloudHostedGames) {
      if (game.external) {
        setLaunchModal({
          kind: 'community-remix',
          game,
          structuredBrief: communityBriefFor(game),
        });
      } else {
        setLaunchModal({
          kind: 'official-remix',
          game,
          isTopEarning: isTopEarningGame(game),
        });
      }
      return;
    }
    if (deferred) { notify(t('Game Studio is coming in Phase 2.'), 'info'); return; }
    try { started(game.external
      ? await gameApi.create({ prompt: communityRemixPrompt(game), genre: game.genre, style: game.style, setting: game.setting, multiplayer: game.multiplayer, orientation: game.orientation ?? 'landscape' })
      : await gameApi.remix(game.id)); }
    catch (error) {
      if (isDeferredP2Error(error)) { deferredRef.current = true; setDeferred(true); notify(t('Game Studio is coming in Phase 2.'), 'info'); }
      else notify(failure(error), 'error');
    }
  };

  const open = (game: GameCardWithMeta) => {
    setOpenId(game.id);
  };

  const all = useMemo(() => {
    const officialAndMine = games.filter(game => game.source !== 'community');
    return [...officialAndMine, ...communityGames];
  }, [games]);

  const opened = openId ? all.find(game => game.id === openId) ?? null : null;
  const openedTitle = opened ? (opened.i18n?.[locale]?.title ?? opened.title) : null;
  useRouteDocumentTitle(openedTitle ? `${openedTitle} · ${t('Game Studio')} — OpenDesign` : `${t('Game Studio')} — OpenDesign`);
  const fanned = all.filter(game => game.source !== 'mine' && game.status === 'published' && coverUrl(game)).slice(0, 5);
  const topEarningCount = useMemo(
    () => all.filter(game => game.source !== 'mine' && game.status === 'published' && isTopEarningGame(game)).length,
    [all],
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const list = all.filter(game => game.source !== 'mine' && game.status === 'published'
      && (category === 'all'
        || (category === 'top-earning' ? isTopEarningGame(game)
          : category === 'portrait' ? game.orientation === 'portrait'
            : game.genre === category))
      && (!needle || [game.title, game.description, game.id, game.i18n?.[locale]?.title, game.i18n?.[locale]?.description, t(genreLabels[game.genre] ?? game.genre)].some(text => text?.toLocaleLowerCase().includes(needle))));
    return sort === 'plays' ? [...list].sort((a, b) => b.plays - a.plays) : sort === 'newest' ? [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) : interleavePortrait(list);
  }, [all, category, query, sort, t, locale]);

  const mine = useMemo(() => games.filter(game => game.source === 'mine').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [games]);
  const browsing = category === 'all' && !query.trim();
  const rowTitle = category === 'all'
    ? t('All games')
    : category === 'top-earning'
      ? t('Top Earning')
      : category === 'portrait'
        ? t('Portrait games')
        : t('{genre} games', { genre: t(genreLabels[category]) });

  const rows = [
    ...(browsing ? [
      { id: 'featured', title: t('Templates'), icon: 'gamepad-line', games: visible },
    ] : [{ id: 'all', title: rowTitle, icon: category === 'top-earning' ? 'sparkling-fill' : 'gamepad-line', games: visible }]),
  ];

  const options: { id: string; label: string; cover?: string | null; selected: boolean; pick: () => void }[] = menu === 'genre'
    ? gameGenres.map(id => ({ id, label: t(genreLabels[id]), cover: genreCovers[id], selected: genre === id, pick: () => setGenre(genre === id ? null : id) }))
    : menu === 'style' ? gameStyles.map(id => ({ id, label: t(styleLabels[id]), cover: styleCovers[id], selected: style === id, pick: () => { setStyle(style === id ? null : id); setMenu('genre'); } }))
    : gameSettings.map(id => ({ id, label: t(settingLabels[id]), cover: settingCovers[id], selected: setting === id, pick: () => { setSetting(setting === id ? null : id); setMenu('genre'); } }));

  const renderComposer = (mode: 'hero' | 'dock') =>
    <div className="om-game-composer" data-mode={mode} onFocus={() => mode === 'dock' && setFocused(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false); }}>
      {mode === 'dock' && <IconButton variant="ghost" className="motion-icon-button om-game-dock-toggle" aria-expanded={expanded} aria-label={expanded ? t('Collapse') : t('Expand')}
        onClick={() => { setToggled(!expanded); if (expanded) { setFocused(false); setMenu('genre'); input.current?.blur(); } }} icon={<RemixIcon name="arrow-down-s-line" className={expanded ? undefined : 'rotate-180'} size={18} />} />}
      <div className="om-game-options" role="group" aria-label={menu === 'genre' ? t('Genre') : menu === 'style' ? t('Style') : t('Setting')} data-menu={menu} data-collapsed={mode === 'dock' && !expanded}>
        {options.map(option => <Button key={option.id} variant="plain" className="om-game-option" aria-pressed={option.selected} onClick={option.pick}>
          {option.cover !== undefined && <span className="om-game-option-art">{option.cover && <img src={option.cover} alt="" />}</span>}
          <span>{option.label}</span>
        </Button>)}
      </div>
      <div className="om-game-input">
        <textarea ref={mode === 'hero' ? input : undefined} rows={3} maxLength={5000} value={prompt} placeholder={t(genrePlaceholders[genre ?? 'none'])} aria-label={t('Describe your game')}
          onChange={event => setPrompt(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); } }} />
        <div className="om-game-input-bar">
          {genre && <span className="om-game-chip" data-active="true"><span className="om-game-chip-art">{genreCovers[genre] && <img src={genreCovers[genre]!} alt="" />}</span>{t(genreLabels[genre])}
            <IconButton variant="plain" className="om-game-chip-clear" aria-label={t('Remove genre')} onClick={() => setGenre(null)} icon={<RemixIcon name="close-line" size={14} />} /></span>}
          <Button variant="plain" className="om-game-chip" aria-expanded={menu === 'style'} data-active={Boolean(style)} onClick={() => { setToggled(null); setMenu(menu === 'style' ? 'genre' : 'style'); }}>
            <RemixIcon name="brush-line" size={15} />{style ? t(styleLabels[style]) : t('Style')}</Button>
          <Button variant="plain" className="om-game-chip" aria-expanded={menu === 'setting'} data-active={Boolean(setting)} onClick={() => { setToggled(null); setMenu(menu === 'setting' ? 'genre' : 'setting'); }}>
            <RemixIcon name="landscape-line" size={15} />{setting ? t(settingLabels[setting]) : t('Setting')}</Button>
          <span className="om-game-ratio" role="radiogroup" aria-label={t('Aspect ratio')}>
            {(['landscape', 'portrait'] as const).map(id => <Button key={id} variant="plain" role="radio" className="om-game-ratio-option" aria-checked={orientation === id} onClick={() => { if (id === 'portrait' && orientation !== 'portrait') { setPlayableAd(true); setMultiplayer(false); } setOrientation(id); }}>
              <RemixIcon name={id === 'portrait' ? 'smartphone-line' : 'computer-line'} size={15} />{t(id === 'portrait' ? 'Portrait' : 'Landscape')}</Button>)}
          </span>
          {orientation === 'portrait' && <label className="om-game-switch"><input type="checkbox" role="switch" checked={playableAd} onChange={event => { setPlayableAd(event.target.checked); if (event.target.checked) setMultiplayer(false); }} /><span aria-hidden="true" />{t('Playable ad')}</label>}
          {cloudHostedGames && <label className="om-game-switch"><input type="checkbox" role="switch" checked={multiplayer && !adBuild} onChange={event => { setMultiplayer(event.target.checked); if (event.target.checked) setPlayableAd(false); }} /><span aria-hidden="true" />{t('Multiplayer')}</label>}
          <IconButton variant="ghost" className="om-game-send" aria-label={t('Start building')} disabled={!brief || submitting} onClick={() => void submit()}
            icon={<RemixIcon name={submitting ? 'loader-4-line' : 'arrow-up-line'} size={18} />} />
        </div>
      </div>
    </div>;

  return <div className="om-game-studio">
    {cloudHostedGames && <GameSidebar games={mine} openId={openId} onOpen={open} />}
    <div className="om-game-main">
    <div ref={root} className="om-game-scroll">
    <div className="om-game-page">
      <div className="om-game-studio-topbar">
        <WorkspaceBack fallback={onExplore} />
        <div className="om-game-studio-topbar-actions">
          {onOpenSuperAgent && (
            <Button
              type="button"
              variant="plain"
              className="om-game-mcp"
              data-testid="game-studio-superagent-entry"
              onClick={onOpenSuperAgent}
            >
              <RemixIcon name="robot-line" size={15} />
              <span>{t('Super Agent')}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            className="om-button h-auto"
            data-testid="game-studio-connect-mcp"
            onClick={openStandaloneMcpModal}
          >
            <RemixIcon name="plug-line" size={15} />
            <span>{t('Connect Cloud MCP')}</span>
          </Button>
        </div>
      </div>

      <section className="om-game-showcase" aria-label={t('Game Studio')}>
        <div className="om-game-fan">{fanned.map((game, index) => <Button key={game.id} variant="plain" className="om-game-fan-card" data-slot={index} aria-label={t('Play {title}', { title: game.title })} onClick={() => open(game)}>
          {coverUrl(game) && <img src={coverUrl(game)!} alt="" />}<span className="om-game-fan-label">{t(genreLabels[game.genre] ?? game.genre)}</span>
        </Button>)}</div>
        <h1 className="om-game-headline">{t('Create your own game in minutes')}</h1>
      </section>

      <section ref={hero} className="om-game-hero" aria-label={t('Describe your game')}>
        {cloudHostedGames && deferred ? (
          <div className="om-card" role="status" data-deferred-p2="true" style={{ padding: 24, textAlign: 'center' }}>
            <p className="om-subtitle">{t('Game Studio is coming in Phase 2.')}</p>
            <p className="om-muted">{t('Game Studio requires local game runtime tools and is scheduled for Phase 2 in OpenMotion Cloud.')}</p>
          </div>
        ) : renderComposer('hero')}
      </section>

      <section className="om-game-market" aria-label={t('Game market')}>
        <h2 className="om-title om-game-explore-title">{t('Explore templates')}</h2>
        <div className="om-game-filters">
          <div className="om-game-genres" role="tablist" aria-label={t('Category')}>
            <Button variant="plain" role="tab" className="om-game-genre-chip" aria-selected={category === 'all'} onClick={() => setCategory('all')}>
              <RemixIcon name="layout-grid-line" size={15} />{t('All')}
            </Button>
            <Button variant="plain" role="tab" className="om-game-genre-chip" data-testid="game-filter-top-earning" aria-selected={category === 'top-earning'} onClick={() => setCategory('top-earning')}>
              <RemixIcon name="sparkling-fill" size={15} />{t('Top Earning')}{topEarningCount > 0 ? ` (${topEarningCount})` : ''}
            </Button>
            {gameGenres.map(id => <Button key={id} variant="plain" role="tab" className="om-game-genre-chip" aria-selected={category === id} onClick={() => setCategory(id)}>
              {genreCovers[id] && <img src={genreCovers[id]!} alt="" />}{t(genreLabels[id])}</Button>)}
            <Button variant="plain" role="tab" className="om-game-genre-chip" aria-selected={category === 'portrait'} onClick={() => setCategory('portrait')}><RemixIcon name="smartphone-line" size={15} />{t('Portrait')}</Button>
          </div>
          <span className="om-game-selects">
            <span className="om-field om-game-search"><RemixIcon name="search-line" size={15} /><input value={query} placeholder={t('Search')} aria-label={t('Search games')} onChange={event => setQuery(event.target.value)} /></span>
            <label className="om-field om-game-sort"><RemixIcon name="sort-desc" size={15} /><select value={sort} aria-label={t('Sort')} onChange={event => setSort(event.target.value as Sort)}>
              <option value="relevance">{t('Relevance')}</option><option value="plays">{t('Most played')}</option><option value="newest">{t('Newest')}</option></select></label>
          </span>
        </div>
        {cloudHostedGames && offline && <p className="om-muted om-game-note">{t('Showing the built-in games. Your games appear once the local game service is running.')}</p>}
        {rows.filter(row => row.games.length || row.id === 'all').map(row => <section key={row.id} className="om-game-row" aria-label={row.title}>
          {row.id !== 'featured' && <header><h2 className="om-subtitle"><RemixIcon name={row.icon} size={16} />{row.title}</h2></header>}
          {row.games.length ? <GameMasonry games={row.games} render={game => <GameTile key={game.id} game={game} locale={locale} onOpen={() => open(game)} />} />
            : <div className="om-discovery-empty om-game-empty-state">
                <RemixIcon name="search-line" size={24} aria-hidden="true" />
                <span>{t('No games match these filters.')}</span>
                {(query.trim() || category !== 'all') && (
                  <Button
                    type="button"
                    variant="ghost"
                    className="om-button h-auto"
                    data-testid="game-reset-filters-btn"
                    onClick={() => { setQuery(''); setCategory('all'); }}
                  >
                    {t('Reset filters')}
                  </Button>
                )}
              </div>}
        </section>)}
      </section>
    </div>

    </div>
    {!(cloudHostedGames && deferred) && <div className="om-game-dock" data-visible={!heroVisible} data-expanded={expanded} inert={heroVisible || undefined} aria-hidden={heroVisible || undefined}>{renderComposer('dock')}</div>}
    </div>

    {opened && createPortal(
      <GameProject
        key={opened.id}
        game={opened}
        playOrigin={playOrigin}
        cloudHostedGames={cloudHostedGames}
        offline={offline || deferred}
        suspendPreview={Boolean(launchModal)}
        onClose={() => setOpenId(null)}
        onRemix={() => void remix(opened)}
        onChange={update}
        onOpenMcp={onOpenMcp}
        notify={notify}
      />,
      document.body,
    )}

    {launchModal && (
      <GameAgentLaunchModal
        target={launchModal}
        onClose={() => setLaunchModal(null)}
        onOpenAccountTokens={onOpenAccountTokens ? () => {
          setLaunchModal(null);
          onOpenAccountTokens();
        } : undefined}
        onNotify={notify}
      />
    )}

    <StudioToastViewport toasts={toast.toasts} dismissToast={toast.dismissToast} />
  </div>;
}

/** A game's own translation of a text field, falling back to the English original. */
const localized = (game: GameCardWithMeta, field: 'description' | 'controls', locale: string) => game.i18n?.[locale]?.[field] ?? game[field];

/** Drafts started from options alone carry the composed English brief as their title; show the picked options instead. */
export function useGameTitle() {
  const { t, locale } = useI18n();
  return (game: GameCardWithMeta) => game.i18n?.[locale]?.title ? game.i18n[locale]!.title!
    : game.source === 'mine' && /^Make an original game in the spirit of "([^"]+)"/.test(game.title) ? t('Make one like this') + ' · ' + /"([^"]+)"/.exec(game.title)![1]
    : game.source === 'mine' && /\b(style|setting)\b|with multiplayer/.test(game.title)
    ? [game.setting && t(settingLabels[game.setting] ?? game.setting), game.style && t(styleLabels[game.style] ?? game.style), t(genreLabels[game.genre] ?? game.genre), game.multiplayer && t('Multiplayer')].filter(Boolean).join(' · ')
    : game.title;
}

/** Canonical editor URL for opening a game's rendered trailer project in Motion. */
export function trailerProjectHref(projectId: string, currentSearch = ''): string {
  return preservePresentation(projectHref(projectId), currentSearch);
}

// One-click trailers stay hidden in Stage 1; gated behind cloudHostedGames for Stage 2 switch-back.
const trailersEnabled = false;

const trailerSteps: Record<'recording' | 'composing' | 'rendering' | 'ready' | 'failed', string> = {
  recording: 'Recording gameplay…', composing: 'Cutting the trailer…', rendering: 'Rendering video…', ready: 'Watch the trailer', failed: 'Make a trailer' };

const statusLabels: Partial<Record<GameCard['status'], string>> = { draft: 'Waiting for your Agent', building: 'Agent is running', ready: 'Ready to publish', failed: 'Not finished' };

function GameTile({ game, locale, onOpen }: { game: GameCardWithMeta; locale: string; onOpen: () => void }) {
  const { t } = useI18n();
  const title = useGameTitle()(game);
  const cover = coverUrl(game) ?? (game.source === 'mine' ? genreCovers[game.genre] : null);
  const status = game.source === 'mine' ? statusLabels[game.status] : undefined;
  const topEarning = isTopEarningGame(game);
  const label = pending(game) || game.status === 'failed' ? t('Show the Agent instruction for {title}', { title }) : t('Play {title}', { title });
  return <article className="om-game-tile" data-status={game.status} data-orientation={game.orientation === 'portrait' ? 'portrait' : undefined}>
    <Button variant="plain" className="om-game-tile-cover" onClick={onOpen} aria-label={label}>
      {cover && game.orientation === 'portrait' && <img className="om-game-tile-backdrop" src={cover} alt="" loading="lazy" decoding="async" />}
      {cover ? <img src={cover} alt="" loading="lazy" decoding="async" /> : <span className="om-game-tile-placeholder">{title}</span>}
      {topEarning && !status && !(game.external && !game.external.embeddable) && <span className="om-game-tag-featured"><RemixIcon name="sparkling-fill" size={12} />{t('Top Earning')}</span>}
      {game.orientation === 'portrait' && !game.multiplayer && <span className="om-game-badge"><RemixIcon name="smartphone-line" size={13} />{t('Portrait')}</span>}
      {status && <span className="om-game-status" data-tone={game.status}>{game.status === 'building' && <RemixIcon name="loader-4-line" size={13} />}{t(status)}</span>}
      {game.external && !game.external.embeddable && <span className="om-game-status"><RemixIcon name="external-link-line" size={13} />{t('External link')}</span>}
      {game.multiplayer && <span className="om-game-badge"><RemixIcon name="group-line" size={13} />{t('{count} players', { count: game.maxPlayers })}</span>}
    </Button>
    <div className="om-game-tile-meta">
      <span className="om-game-tile-icon">{cover && <img src={cover} alt="" />}</span>
      <strong>{title}</strong>
      {game.external ? <a className="om-muted" href={game.external.postUrl} target="_blank" rel="noopener noreferrer">{game.external.author}</a>
        : game.plays > 0 && <span className="om-muted"><RemixIcon name="play-circle-line" size={14} />{formatPlays(game.plays, locale)}</span>}
    </div>
  </article>;
}

/**
 * Playable template detail view:
 * - Desktop iframe & direct mobile touch link point to the independent cookieless static playable domain.
 * - Single merged Remix + Share bar (zero duplicate buttons).
 * - Social reactions, favorites, trailer generation, and comments stay hidden in Stage 1 (`!cloudHostedGames`)
 *   to prevent 501/401 errors while remaining 1-flag ready for Stage 2.
 */
function GameProject({
  game,
  playOrigin,
  cloudHostedGames,
  offline,
  suspendPreview,
  onClose,
  onRemix,
  onChange,
  notify,
}: {
  game: GameCardWithMeta;
  playOrigin: string | null;
  cloudHostedGames: boolean;
  offline: boolean;
  suspendPreview?: boolean;
  onClose: () => void;
  onRemix: () => void;
  onChange: (game: GameCardWithMeta) => void;
  onOpenMcp: () => void;
  notify: (message: string, tone: 'info' | 'error') => void;
}) {
  const { t, locale } = useI18n();
  const [view, setView] = useState<'preview' | 'code' | 'trailer'>('preview');
  const [url, setUrl] = useState<string | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null), close = useRef<HTMLButtonElement>(null), stage = useRef<HTMLDivElement>(null);
  const gameTitle = useGameTitle();
  const mine = game.source === 'mine';
  const playable = !pending(game) && game.status !== 'failed';
  const hasCode = cloudHostedGames && playable && !game.external;
  const trailer = game.trailer;
  const trailerBusy = cloudHostedGames && trailer && ['recording', 'composing', 'rendering'].includes(trailer.status);
  const trailerReady = cloudHostedGames && trailersEnabled && trailer?.status === 'ready' && Boolean(trailer.videoUrl);
  const canTrailer = cloudHostedGames && trailersEnabled && playable && !game.external && !offline;
  const status = mine ? statusLabels[game.status] : undefined;

  useEffect(() => {
    if (!playable) { setUrl(null); return; }
    let revoked: string | null = null, cancelled = false;
    const withRoom = (value: string) => {
      if (!game.multiplayer || value.startsWith('blob:') || game.external) return value;
      const target = new URL(value, location.href);
      if (!target.searchParams.has('room')) target.searchParams.set('room', 'play-' + Math.random().toString(36).slice(2, 8));
      return target.origin === location.origin ? target.pathname + target.search : target.href;
    };
    void playableUrl(game, playOrigin).then(withRoom).then(next => {
      if (cancelled) { if (next.startsWith('blob:')) URL.revokeObjectURL(next); return; }
      if (next.startsWith('blob:')) revoked = next;
      setUrl(next);
    }).catch(() => notify(t('This game could not be loaded.'), 'error'));
    return () => { cancelled = true; if (revoked) URL.revokeObjectURL(revoked); };
  }, [game.id, game.playUrl, playOrigin, playable, reload]);

  useEffect(() => {
    if (cloudHostedGames && playable && !offline && !game.external) {
      gameApi.play(game.id).then(onChange).catch(() => {});
    }
  }, [cloudHostedGames, game.id, playable, offline]);

  useEffect(() => {
    if (!hasCode || view !== 'code' || !playable || source !== null) return;
    let live = true;
    void gameSource(game).then(text => { if (live) setSource(text); }).catch(() => { if (live) setSource(''); });
    return () => { live = false; };
  }, [hasCode, view, playable, source, reload]);

  useEffect(() => {
    if (!trailerBusy) return;
    const timer = setInterval(() => { void gameApi.trailer(game.id).then(next => onChange({ ...game, trailer: next })).catch(() => {}); }, 3000);
    return () => clearInterval(timer);
  }, [game.id, trailerBusy]);

  const startTrailer = async () => {
    try { onChange({ ...game, trailer: await gameApi.startTrailer(game.id) }); notify(t('Making the trailer. It takes a few minutes; you can keep playing.'), 'info'); }
    catch (error) { notify(t('The trailer could not be started: {reason}', { reason: (error as Error).message }), 'error'); }
  };
  const openTrailerProject = () => { if (trailer?.projectId) window.location.assign(trailerProjectHref(trailer.projectId, location.search)); };

  useEffect(() => {
    close.current?.focus();
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && document.activeElement !== frame.current) onClose(); };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);

  const act = (request: () => Promise<GameCard>) => offline
    ? notify(t('Start the local game service to save reactions.'), 'info')
    : void request().then(onChange).catch(() => notify(t('Could not save. Try again.'), 'error'));

  const directPlayHref = url ? (url.startsWith('blob:') ? url : new URL(url, location.href).href) : null;
  const share = async () => {
    if (!directPlayHref || directPlayHref.startsWith('blob:')) {
      notify(t('This game has no shareable link yet. Publishing to the web is not available.'), 'info');
      return;
    }
    const ok = await copyTextToClipboard(directPlayHref);
    if (ok) {
      notify(isLocalOnly(directPlayHref) ? t('Link copied. It only opens on this computer; publishing to the web is not available yet.') : t('Game link copied.'), 'info');
    } else {
      notify(t('Could not copy the link.'), 'error');
    }
  };

  const iframeSandbox = game.external || isCrossOriginPlayableUrl(url)
    ? 'allow-scripts allow-same-origin allow-pointer-lock allow-popups allow-forms'
    : 'allow-scripts allow-pointer-lock allow-forms';

  return <div className="om-game-project" role="dialog" aria-modal="true" aria-label={game.title} data-testid="game-detail-dialog">
    <header className="om-game-project-top">
      <IconButton ref={close} variant="ghost" className="motion-icon-button" aria-label={t('Back to the game market')} onClick={onClose} icon={<RemixIcon name="arrow-left-line" size={18} />} />
      <h1 className="om-subtitle">{gameTitle(game)}</h1>
      {isTopEarningGame(game) && <span className="om-game-tag-pill"><RemixIcon name="sparkling-fill" size={13} />{t('Top Earning')}</span>}
    </header>
    <aside className="om-game-project-side">
      <div className="om-game-project-body">
        {status && <p className="om-game-status-line" data-tone={game.status}>{game.status === 'building' && <RemixIcon name="loader-4-line" size={14} />}{t(status)}</p>}
        {(gameTitle(game) === game.title || game.i18n?.[locale]?.title) && <p>{localized(game, 'description', locale)}</p>}
        <dl className="om-game-facts">
          <div><dt>{t('Genre')}</dt><dd>{t(genreLabels[game.genre] ?? game.genre)}</dd></div>
          {game.style && <div><dt>{t('Style')}</dt><dd>{t(styleLabels[game.style] ?? game.style)}</dd></div>}
          {game.setting && <div><dt>{t('Setting')}</dt><dd>{t(settingLabels[game.setting] ?? game.setting)}</dd></div>}
          <div><dt>{t('Players')}</dt><dd>{game.multiplayer ? t('{count} players', { count: game.maxPlayers }) : t('Single player')}</dd></div>
          {game.controls && <div><dt>{t('Controls')}</dt><dd>{localized(game, 'controls', locale)}</dd></div>}
        </dl>
      </div>
      {canTrailer && <div className="om-game-trailer">
        {trailerBusy ? <Button variant="ghost" className="om-button h-auto om-game-trailer-cta" disabled><RemixIcon name="loader-4-line" size={16} />{t(trailerSteps[trailer!.status])}{typeof trailer!.progress === 'number' ? ` · ${Math.round(trailer!.progress * 100)}%` : ''}</Button>
          : trailerReady ? <>
            <Button variant="ghost" className="om-button h-auto om-game-trailer-cta" onClick={() => setView('trailer')}><RemixIcon name="film-line" size={16} />{t('Watch the trailer')}</Button>
            <span className="om-game-actions">
              {trailer!.projectId && <Button variant="ghost" className="om-button h-auto" onClick={openTrailerProject}><RemixIcon name="edit-line" size={15} />{t('Edit in Motion')}</Button>}
              <Button variant="ghost" className="om-button h-auto" onClick={() => void startTrailer()}><RemixIcon name="refresh-line" size={15} />{t('Make again')}</Button>
            </span></>
          : <Button variant="ghost" className="om-button h-auto om-game-trailer-cta" onClick={() => void startTrailer()}><RemixIcon name="film-line" size={16} />{t('Make a trailer')}</Button>}
        {trailer?.status === 'failed' && <p className="om-game-trailer-error">{t('The trailer could not be made: {reason}', { reason: trailer.error ?? '' })}</p>}
      </div>}

      {/* Single consolidated Remix / Share footer (zero duplicate buttons). Social reactions gated behind cloudHostedGames. */}
      {playable && !mine && (
        <footer className="om-game-actions" role="toolbar" aria-label={t('Game actions')}>
          <Button
            variant="ghost"
            className="om-button h-auto"
            data-primary
            data-testid="game-detail-remix-btn"
            onClick={onRemix}
          >
            <RemixIcon name="add-line" size={16} />
            {t('Make one like this')}
          </Button>
          {cloudHostedGames && !game.external && (
            <>
              <IconButton variant="ghost" className="motion-icon-button" aria-pressed={game.favorite} aria-label={game.favorite ? t('Remove from favorites') : t('Add to favorites')} onClick={() => act(() => gameApi.favorite(game.id, !game.favorite))} icon={<RemixIcon name={game.favorite ? 'bookmark-fill' : 'bookmark-line'} size={17} />} />
              <IconButton variant="ghost" className="motion-icon-button" aria-pressed={game.reaction === 1} aria-label={t('Like')} onClick={() => act(() => gameApi.react(game.id, game.reaction === 1 ? 0 : 1))} icon={<RemixIcon name={game.reaction === 1 ? 'thumb-up-fill' : 'thumb-up-line'} size={17} />} />
              <IconButton variant="ghost" className="motion-icon-button" aria-pressed={game.reaction === -1} aria-label={t('Dislike')} onClick={() => act(() => gameApi.react(game.id, game.reaction === -1 ? 0 : -1))} icon={<RemixIcon name={game.reaction === -1 ? 'thumb-down-fill' : 'thumb-down-line'} size={17} />} />
            </>
          )}
          <IconButton
            variant="ghost"
            className="motion-icon-button"
            data-testid="game-detail-share-btn"
            aria-label={t('Copy link')}
            onClick={() => void share()}
            icon={<RemixIcon name="share-forward-line" size={17} />}
          />
          {game.external && (
            <a className="om-button h-auto om-game-external-credit" href={game.external.postUrl} target="_blank" rel="noopener noreferrer">
              <RemixIcon name="external-link-line" size={15} />
              <span>{t('Made by {author} · {model}', { author: game.external.author, model: game.external.model })}</span>
            </a>
          )}
        </footer>
      )}
    </aside>

    <section className="om-game-preview" aria-label={t('Preview')}>
      <header>
        {hasCode || trailerReady ? <div className="om-segmented" role="tablist">
          <Button variant="plain" role="tab" className="om-nav-item" aria-selected={view === 'preview'} onClick={() => setView('preview')}><RemixIcon name="play-fill" size={15} />{t('Preview')}</Button>
          {hasCode && <Button variant="plain" role="tab" className="om-nav-item" aria-selected={view === 'code'} onClick={() => setView('code')}><RemixIcon name="code-s-slash-line" size={15} />{t('Code')}</Button>}
          {trailerReady && <Button variant="plain" role="tab" className="om-nav-item" aria-selected={view === 'trailer'} onClick={() => setView('trailer')}><RemixIcon name="film-line" size={15} />{t('Trailer')}</Button>}
        </div> : <span />}
        <span className="om-game-preview-tools">
          <IconButton variant="ghost" className="motion-icon-button" aria-label={t('Reload game')} disabled={!playable} onClick={() => { setSource(null); setReload(value => value + 1); }} icon={<RemixIcon name="refresh-line" size={17} />} />
          <IconButton variant="ghost" className="motion-icon-button" aria-label={t('Full screen')} disabled={!url} onClick={() => void (view === 'preview' ? frame.current : stage.current)?.requestFullscreen?.()} icon={<RemixIcon name="fullscreen-line" size={17} />} />
          {directPlayHref && (
            <a
              className="om-button h-auto om-game-mobile-play-link"
              data-testid="game-detail-open-playable-link"
              href={directPlayHref}
              target="_blank"
              rel="noopener noreferrer"
            >
              <RemixIcon name="external-link-line" size={15} />
              {t('Open in new window')}
            </a>
          )}
        </span>
      </header>
      <div ref={stage} className="om-game-stage" data-orientation={game.orientation === 'portrait' && playable && view === 'preview' ? 'portrait' : undefined}>
        {!playable && game.status !== 'building' ? <GameHandoff game={game} notify={notify} />
          : !playable ? <div className="om-game-waiting"><RemixIcon name="loader-4-line" size={28} />
            <strong>{t('Agent is running…')}</strong>
            <span className="om-muted">{t('The game will load here when it is ready.')}</span></div>
          : view === 'code' ? <pre className="om-game-code" tabIndex={0}>{source ?? t('Loading game…')}</pre>
          : view === 'trailer' && trailerReady ? <video className="om-game-trailer-video" src={trailer!.videoUrl!.replace(/^\/api\//, '/motion-api/')} controls autoPlay playsInline />
          : game.external && !game.external.embeddable ? <div className="om-game-external">
              {coverUrl(game) && <img src={coverUrl(game)!} alt="" />}
              <div><strong>{t('This game only runs on the creator’s site.')}</strong>
                {directPlayHref && (
                  <a className="om-button h-auto om-game-mobile-play-link" data-primary href={directPlayHref} target="_blank" rel="noopener noreferrer">
                    <RemixIcon name="external-link-line" size={15} />{t('Play on the creator’s page')}
                  </a>
                )}
              </div>
            </div>
          : url ? <>
              {suspendPreview && (
                <div className="om-game-external" data-testid="game-stage-suspended" aria-hidden="true">
                  {coverUrl(game) && <img src={coverUrl(game)!} alt="" />}
                </div>
              )}
              <iframe
                key={reload}
                ref={frame}
                src={url}
                title={game.title}
                sandbox={iframeSandbox}
                allow="fullscreen; gamepad; autoplay; clipboard-write"
                hidden={suspendPreview}
                aria-hidden={suspendPreview || undefined}
                data-suspended={suspendPreview ? 'true' : undefined}
              />
            </>
          : <span className="om-muted">{t('Loading game…')}</span>}
      </div>
    </section>
  </div>;
}

/** Spreads portrait games through the list (one after every two landscape games) so the waterfall mixes both shapes. */
function interleavePortrait(list: GameCardWithMeta[]) {
  const portrait = list.filter(game => game.orientation === 'portrait'), others = list.filter(game => game.orientation !== 'portrait');
  if (!portrait.length || !others.length) return list;
  const mixed: GameCardWithMeta[] = [];
  others.forEach((game, index) => { mixed.push(game); if (index % 2 === 1 && portrait.length) mixed.push(portrait.shift()!); });
  return [...mixed, ...portrait];
}

const masonryGap = 12, masonryMinColumn = 280, tileMetaHeight = 0;

function GameMasonry({ games, render }: { games: GameCardWithMeta[]; render: (game: GameCardWithMeta) => React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = box.current; if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element); return () => observer.disconnect();
  }, []);
  const count = Math.max(1, Math.floor((width + masonryGap) / (masonryMinColumn + masonryGap)));
  const columns = useMemo(() => {
    const column = width ? (width - masonryGap * (count - 1)) / count : masonryMinColumn;
    const lists: GameCardWithMeta[][] = Array.from({ length: count }, () => []), heights = Array(count).fill(0) as number[];
    for (const game of games) {
      const shortest = heights.indexOf(Math.min(...heights));
      lists[shortest].push(game);
      heights[shortest] += column * 9 / 16 + tileMetaHeight + masonryGap;
    }
    return lists;
  }, [games, count, width]);
  return <div ref={box} className="om-game-masonry">{columns.map((list, index) => <div key={index} className="om-game-masonry-column">{list.map(render)}</div>)}</div>;
}

function GameSidebar({ games, openId, onOpen }: { games: GameCardWithMeta[]; openId: string | null; onOpen: (game: GameCardWithMeta) => void }) {
  const { t } = useI18n();
  const title = useGameTitle();
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsedState] = useState(() => { try { return localStorage.getItem('om-game-sidebar') === 'collapsed'; } catch { return false; } });
  const setCollapsed = (value: boolean) => { setCollapsedState(value); try { localStorage.setItem('om-game-sidebar', value ? 'collapsed' : 'open'); } catch { /* storage unavailable */ } };
  const toggleLabel = t(collapsed ? 'Show my games' : 'Hide my games');
  const needle = query.trim().toLocaleLowerCase();
  const shown = needle ? games.filter(game => title(game).toLocaleLowerCase().includes(needle)) : games;
  return <aside className="om-game-sidebar" data-collapsed={collapsed} aria-label={t('My games')}>
    <div className="om-game-sidebar-head">
      {!collapsed && <h2 className="om-game-sidebar-title">{t('My games')}</h2>}
      <Tooltip label={toggleLabel} wrap><IconButton variant="ghost" type="button" className="motion-icon-button" aria-expanded={!collapsed} aria-label={toggleLabel} onClick={() => setCollapsed(!collapsed)} icon={<MotionIcon name="sidebar" size={16} />} /></Tooltip>
    </div>
    {!collapsed && games.length > 0 && <span className="om-field om-game-sidebar-search"><RemixIcon name="search-line" size={15} /><input value={query} placeholder={t('Search my games')} aria-label={t('Search my games')} onChange={event => setQuery(event.target.value)} /></span>}
    <nav className="om-game-sidebar-list">
      {shown.map(game => {
        const cover = coverUrl(game) ?? genreCovers[game.genre];
        const status = game.status === 'draft' ? t('Waiting for your Agent') : game.status === 'building' ? t('Agent is running') : game.status === 'failed' ? t('Not finished') : game.status === 'ready' ? t('Ready to publish') : t('Finished');
        return <Button key={game.id} variant="plain" className="om-game-sidebar-row" aria-label={collapsed ? `${title(game)} · ${status}` : undefined} aria-current={openId === game.id ? 'page' : undefined} onClick={() => onOpen(game)}>
          <span className="om-game-sidebar-thumb">{cover && <img src={cover} alt="" />}{collapsed && pending(game) && <RemixIcon name="loader-4-line" size={12} />}</span>
          {!collapsed && <span className="om-game-sidebar-text"><strong>{title(game)}</strong>
            <span className="om-muted" data-tone={game.status}>{game.status === 'building' && <RemixIcon name="loader-4-line" size={12} />}{status}</span></span>}
        </Button>;
      })}
      {!games.length && !collapsed && <p className="om-muted om-game-sidebar-empty">{t('Games you make appear here.')}</p>}
    </nav>
  </aside>;
}

function GameHandoff({ game, notify }: { game: GameCardWithMeta; notify: (message: string, tone: 'info' | 'error') => void }) {
  const { t } = useI18n();
  const [instruction, setInstruction] = useState<string | null>(() => storedInstruction(game.id));
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    void gameApi.handoff(game.id).then(handoff => { if (!live) return; setInstruction(handoff.agentInstruction); rememberInstruction(game.id, handoff.agentInstruction); }).catch(() => {});
    return () => { live = false; };
  }, [game.id]);
  const copy = async () => {
    if (!instruction) return;
    if (await copyTextToClipboard(instruction)) { setCopied(true); notify(t('Instruction copied'), 'info'); }
    else notify(t('Could not copy. Select the instruction and copy it.'), 'error');
  };
  const stopped = game.status === 'failed';
  return <div className="om-game-handoff" data-tone={game.status}>
    <RemixIcon name={stopped ? 'error-warning-line' : 'robot-line'} size={26} />
    <strong>{stopped ? t('The Agent stopped before finishing this game.') : t('Hand this game to your Agent')}</strong>
    <ol className="om-game-handoff-steps">
      <li>{t('Open Codex, Claude Code or another Agent connected to OpenMotion MCP.')}</li>
      <li>{t('Send the instruction below. It names this game, the brief and the steps.')}</li>
      <li>{t('This page shows “Agent is running” once the Agent starts, and the game when it is ready.')}</li>
    </ol>
    <div className="om-game-handoff-actions">
      <Button variant="ghost" className="om-button h-auto" data-primary disabled={!instruction} onClick={() => void copy()}><RemixIcon name={copied ? 'check-line' : 'file-copy-line'} size={15} />{copied ? t('Instruction copied') : t('Copy instruction')}</Button>
      <a className="om-button om-game-handoff-link" title={t('Needs the Codex desktop app. Opens a new chat with the instruction filled in; press send yourself.')} aria-disabled={!instruction || undefined} href={instruction ? `codex://new?prompt=${encodeURIComponent(instruction)}` : undefined}><RemixIcon name="external-link-line" size={15} />{t('Open in Codex')}</a>
    </div>
    <pre className="om-game-handoff-text" tabIndex={0} aria-label={t('Agent instruction')}>{instruction ?? t('Loading instruction…')}</pre>
  </div>;
}

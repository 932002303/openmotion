import { Button } from 'open-design-ui/button';
import { useState } from 'react';
import { StudioToastViewport } from '../components/StudioToastViewport';
import { useToast } from '../hooks/useToast';
import { useI18n, useRouteDocumentTitle } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { GameAgentLaunchModal } from './game/GameAgentLaunchModal';
import { reportOpenGameMcpGuideClick } from './game/gameTracking';
import './superAgentPromptPage.css';

/**
 * Ultra-lightweight SuperAgent Local MCP Prompt Page (Q2 / D3).
 * Intentionally static — does NOT ship the 50+ file desktop SuperAgent runtime or Surprise Me swipe feed.
 * Clearly informs visitors that Cloud SuperAgent is coming soon and routes them to Cloud MCP setup or Game Studio Remix.
 */
export function SuperAgentPromptPage({
  onOpenMcpPage,
  onOpenGameStudio,
  onOpenAccountTokens,
}: {
  onOpenMcpPage: () => void;
  onOpenGameStudio: () => void;
  onOpenAccountTokens: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [modalOpen, setModalOpen] = useState(false);
  useRouteDocumentTitle(`${t('Super Agent')} — OpenDesign`);

  const openMcpModal = () => {
    reportOpenGameMcpGuideClick('super_agent_prompt');
    setModalOpen(true);
  };

  return (
    <main className="om-superagent-prompt-page" data-testid="superagent-local-mcp-prompt">
      <section className="om-superagent-prompt-card" aria-labelledby="superagent-prompt-title">
        <div className="om-superagent-prompt-head">
          <span className="om-superagent-prompt-icon" aria-hidden="true">
            <RemixIcon name="robot-line" size={22} />
          </span>
          <span className="om-badge" data-active="true">{t('Cloud SuperAgent · Coming Soon')}</span>
        </div>

        <h1 id="superagent-prompt-title">
          {t('Cloud SuperAgent is coming soon — build games today with Cloud MCP in your local Agent')}
        </h1>

        <p className="om-superagent-prompt-lead">
          {t('Hosted cloud SuperAgent workspaces are coming soon. Right now, you can connect OpenDesign Cloud MCP inside Codex, Claude Code, Cursor, DeepSeek Harness, WorkBuddy, or Doubao Work to unlock the full OpenGame toolkit locally.')}
        </p>

        <ul className="om-superagent-prompt-highlights">
          <li>
            <RemixIcon name="check-line" size={16} aria-hidden="true" />
            <span>{t('Browse & remix 274+ official playable templates and 4 starter kits directly from your local Agent.')}</span>
          </li>
          <li>
            <RemixIcon name="check-line" size={16} aria-hidden="true" />
            <span>{t('Search 10 open 2D/3D free asset sources and generate AI images, music, SFX, and voice via Cloud MCP.')}</span>
          </li>
          <li>
            <RemixIcon name="check-line" size={16} aria-hidden="true" />
            <span>{t('Follow all 21 OpenGame development guides, including fast greybox preview and TapTap / WeChat porting.')}</span>
          </li>
        </ul>

        <div className="om-superagent-prompt-actions">
          <Button
            type="button"
            variant="ghost"
            className="om-button h-auto"
            data-primary
            data-testid="superagent-configure-mcp-btn"
            onClick={openMcpModal}
          >
            <RemixIcon name="plug-line" size={16} />
            <span>{t('Configure Cloud MCP')}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="om-button h-auto"
            data-testid="superagent-go-studio-btn"
            onClick={onOpenGameStudio}
          >
            <RemixIcon name="gamepad-line" size={16} />
            <span>{t('Go to Game Studio to Remix')}</span>
          </Button>
          <Button
            type="button"
            variant="plain"
            className="om-nav-item"
            onClick={() => {
              reportOpenGameMcpGuideClick('super_agent_prompt');
              onOpenMcpPage();
            }}
          >
            <span>{t('Open full MCP guide')}</span>
            <RemixIcon name="arrow-right-s-line" size={15} />
          </Button>
        </div>
      </section>

      {modalOpen && (
        <GameAgentLaunchModal
          target={{ kind: 'connect', entrySource: 'super_agent_prompt' }}
          onClose={() => setModalOpen(false)}
          onOpenAccountTokens={() => {
            setModalOpen(false);
            onOpenAccountTokens();
          }}
          onNotify={(message, tone) => toast.showToast(message, tone, 'feedback')}
        />
      )}

      <StudioToastViewport {...toast} />
    </main>
  );
}

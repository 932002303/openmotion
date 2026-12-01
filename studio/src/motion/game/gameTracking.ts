// OpenGame Stage 1 dedicated Wednesday analytics reporters (PRD S10).
// Every event carries strict OpenGame attribution (`product_surface: 'opengame'`, `studio_id: 'game'`),
// never mixes into OpenMotion/skills funnels, and NEVER transmits raw prompts, custom notes, game titles, or tokens.
import { send, slugField } from '../reporting';
import type { GameMcpClientId } from '../mcpClients';

export type OpenGameMcpGuideEntrySource =
  | 'studio_header'
  | 'super_agent_prompt'
  | 'mcp_page'
  | 'empty_state';

export type OpenGameMcpConnectEntrySource =
  | 'studio_header'
  | 'super_agent_prompt'
  | 'mcp_page'
  | 'modal';

export type OpenGameMcpConnectAction = 'copy' | 'copy_and_open' | 'cursor_install';
export type OpenGameRemixAction = 'copy' | 'copy_and_open';
export type OpenGameCopyOutcome = 'success' | 'fallback_manual' | 'failure';
export type OpenGameRemixSource = 'template' | 'community' | 'new_brief';

const OPENGAME_ATTRIBUTION = {
  product_surface: 'opengame',
  studio_id: 'game',
} as const;

/** Event 1 (PRD S10): MCP 引导点击 — standalone MCP guide/modal entry click. */
export function reportOpenGameMcpGuideClick(
  entrySource: OpenGameMcpGuideEntrySource,
  mcpClient?: GameMcpClientId,
): void {
  send('opengame_mcp_guide_click', {
    ...OPENGAME_ATTRIBUTION,
    entry_source: entrySource,
    ...(mcpClient ? { mcp_client: mcpClient } : {}),
  });
}

/** Event 2 (PRD S10): 接入指令复制 — copying/launching a standalone Cloud MCP connection instruction or Cursor HTTP install. */
export function reportOpenGameMcpConnectCopy(params: {
  mcpClient: GameMcpClientId;
  action: OpenGameMcpConnectAction;
  entrySource: OpenGameMcpConnectEntrySource;
  outcome: OpenGameCopyOutcome;
}): void {
  send('opengame_mcp_connect_copy', {
    ...OPENGAME_ATTRIBUTION,
    mcp_client: params.mcpClient,
    action: params.action,
    entry_source: params.entrySource,
    outcome: params.outcome,
  });
}

/** Event 3 (PRD S10): Remix 指令复制 — copying/launching a New Game brief, Official Template Remix, or Community Inspiration instruction. */
export function reportOpenGameRemixPromptCopy(params: {
  gameSource: OpenGameRemixSource;
  mcpClient: GameMcpClientId;
  action: OpenGameRemixAction;
  hasCustomNotes: boolean;
  outcome: OpenGameCopyOutcome;
  templateId?: string | null;
  isTopEarning?: boolean;
  genre?: string | null;
  orientation?: 'landscape' | 'portrait';
  playableAd?: boolean;
}): void {
  send('opengame_remix_prompt_copy', {
    ...OPENGAME_ATTRIBUTION,
    game_source: params.gameSource,
    mcp_client: params.mcpClient,
    action: params.action,
    has_custom_notes: Boolean(params.hasCustomNotes),
    outcome: params.outcome,
    ...slugField('template_id', params.templateId ?? undefined),
    ...(typeof params.isTopEarning === 'boolean' ? { is_top_earning: params.isTopEarning } : {}),
    ...slugField('game_genre', params.genre ?? undefined),
    ...(params.orientation ? { game_orientation: params.orientation } : {}),
    ...(typeof params.playableAd === 'boolean' ? { playable_ad: params.playableAd } : {}),
  });
}

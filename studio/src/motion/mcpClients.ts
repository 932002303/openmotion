import { isStreamableHttpTransport, supportsChatgptCloud, type IntegrationHost, type IntegrationInfo } from '../../../shared/integration';

export const mcpClients = [
  { id: 'codex', name: 'Codex', brand: 'codex', host: 'codex' },
  { id: 'claude', name: 'Claude Code', brand: 'claude-code', host: 'claude' },
  { id: 'desktop', name: 'Claude Desktop', brand: 'claude-desktop', host: 'mcp' },
  { id: 'cursor', name: 'Cursor', brand: 'cursor-agent', host: 'mcp' },
  { id: 'deepseek', name: 'DeepSeek Harness', brand: 'deepseek', host: 'deepseek' },
  { id: 'workbuddy', name: 'WorkBuddy', brand: 'codebuddy', host: 'mcp' },
  { id: 'doubao', name: 'Doubao Work', brand: 'doubao', host: 'mcp' },
  { id: 'chatgpt', name: 'ChatGPT', brand: 'openai', host: 'chatgpt' },
  { id: 'mcp', name: 'Other MCP clients', brand: 'mcp', host: 'mcp' },
] as const satisfies readonly { id: string; name: string; brand: string; host: IntegrationHost }[];

export type McpClient = typeof mcpClients[number]['id'];

const gameClientOrder = ['codex', 'claude', 'cursor', 'deepseek', 'workbuddy', 'doubao', 'desktop', 'mcp'] as const;

/** Stage 1 Game Studio multi-client modal list: 5 platforms + Cursor in P0->P1 priority order; ChatGPT hidden. */
export const gameMcpClients = gameClientOrder.map(
  id => mcpClients.find((client): client is Exclude<(typeof mcpClients)[number], { id: 'chatgpt' }> => client.id === id)!,
);

export type GameMcpClientId = (typeof gameMcpClients)[number]['id'];

type Client = typeof mcpClients[number];

export function supportsLocalConnection(client: Client): client is Exclude<Client, { host: 'chatgpt' }> {
  return client.host !== 'chatgpt' && client.id !== 'workbuddy' && client.id !== 'doubao';
}

export function supportsConnection(
  client: typeof mcpClients[number],
  info: IntegrationInfo | null | undefined,
): boolean {
  if (client.host !== 'chatgpt') return true;
  return supportsChatgptCloud(info);
}

function encodeBase64Utf8(json: string): string | null {
  try {
    const bytes = new TextEncoder().encode(json);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  } catch {
    return null;
  }
}

/**
 * Resolve the active Cloud MCP endpoint URL dynamically from discovery info or current browser origin.
 * Never hardcodes a production domain.
 */
export function resolveDynamicMcpUrl(
  info: IntegrationInfo | null | undefined,
  fallbackOrigin?: string,
): string | null {
  if (info && isStreamableHttpTransport(info.transport) && info.transport.url) {
    return info.transport.url;
  }
  const rawOrigin =
    fallbackOrigin
    ?? info?.previewUrl
    ?? (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
      ? window.location.origin
      : null);
  if (!rawOrigin) return null;
  try {
    return `${new URL(rawOrigin).origin}/mcp`;
  } catch {
    return null;
  }
}

/**
 * Build a Cursor one-click MCP install deeplink for BOTH Cloud Streamable HTTP and local stdio modes.
 * Fixes the Cloud P1 bug where `streamable-http` returned `null` and broke the Cursor install button.
 */
export function buildCursorMcpInstallDeeplink(
  info: IntegrationInfo | null | undefined,
  fallbackOrigin?: string,
): string | null {
  if (info && isStreamableHttpTransport(info.transport)) {
    const encoded = encodeBase64Utf8(JSON.stringify({ url: info.transport.url }));
    return encoded ? `cursor://anysphere.cursor-deeplink/mcp/install?name=openmotion&config=${encodeURIComponent(encoded)}` : null;
  }
  if (info && info.transport.type === 'stdio' && info.deployment?.type !== 'docker') {
    const encoded = encodeBase64Utf8(JSON.stringify({
      command: info.transport.command,
      args: info.transport.args,
      env: info.transport.env,
    }));
    return encoded ? `cursor://anysphere.cursor-deeplink/mcp/install?name=openmotion&config=${encodeURIComponent(encoded)}` : null;
  }
  if (!info && fallbackOrigin) {
    const mcpUrl = resolveDynamicMcpUrl(null, fallbackOrigin);
    if (!mcpUrl) return null;
    const encoded = encodeBase64Utf8(JSON.stringify({ url: mcpUrl }));
    return encoded ? `cursor://anysphere.cursor-deeplink/mcp/install?name=openmotion&config=${encodeURIComponent(encoded)}` : null;
  }
  return null;
}

/** Optional VS Code one-click Streamable HTTP MCP install URI. */
export function buildVsCodeMcpInstallDeeplink(mcpUrl: string): string {
  const payload = JSON.stringify({ name: 'openmotion', type: 'http', url: mcpUrl });
  return `vscode:mcp/install?${encodeURIComponent(payload)}`;
}

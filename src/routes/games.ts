import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { CloudError, isCloudError } from '../contracts/errors.ts';
import type { Logger } from '../infra/logger.ts';
import type { GameCatalogService } from '../services/game-catalog-service.ts';

export interface GameCatalogRoutesDeps {
  gameCatalog: GameCatalogService;
  logger?: Logger;
}

const CATALOG_LIST_CACHE_CONTROL = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600';
const COVER_CACHE_CONTROL = 'public, max-age=86400, stale-while-revalidate=604800';
const KIT_FILE_CACHE_CONTROL = 'public, max-age=3600, stale-while-revalidate=86400';

function matchesIfNoneMatch(headerValue: string | null | undefined, etag: string): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (trimmed === '*') return true;
  const normalizedTarget = etag.replace(/^W\//i, '');
  return trimmed.split(',').some((candidate) => {
    const token = candidate.trim();
    return token === etag || token.replace(/^W\//i, '') === normalizedTarget;
  });
}

function buildPublicJsonResponse(
  payload: unknown,
  ifNoneMatch?: string | null,
  headOnly = false,
): Response {
  const body = JSON.stringify(payload);
  const etag = `"sha256:${createHash('sha256').update(body, 'utf8').digest('hex')}"`;
  if (matchesIfNoneMatch(ifNoneMatch, etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        'Cache-Control': CATALOG_LIST_CACHE_CONTROL,
        Vary: 'Origin',
      },
    });
  }
  return new Response(headOnly ? null : body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(body, 'utf8')),
      ETag: etag,
      'Cache-Control': CATALOG_LIST_CACHE_CONTROL,
      Vary: 'Origin',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function parseOptionalInt(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new CloudError('INVALID_ARGUMENT', `Query parameter '${name}' must be a non-negative integer`, {
      status: 400,
      applied: false,
    });
  }
  return parsed;
}

function parseOptionalBool(raw: string | undefined): boolean | undefined {
  if (raw === undefined || raw === '') return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === '1' || lower === 'true' || lower === 'yes') return true;
  if (lower === '0' || lower === 'false' || lower === 'no') return false;
  return undefined;
}

function extractKitSubpath(requestUrl: string, kitId: string): string {
  const pathname = new URL(requestUrl).pathname;
  const marker = `/kits/${encodeURIComponent(kitId)}/`;
  const rawMarker = `/kits/${kitId}/`;
  const idx = pathname.indexOf(marker) >= 0 ? pathname.indexOf(marker) + marker.length : pathname.indexOf(rawMarker) >= 0 ? pathname.indexOf(rawMarker) + rawMarker.length : -1;
  if (idx < 0 || idx >= pathname.length) {
    throw new CloudError('INVALID_PATH', 'Missing kit file path', { status: 400, applied: false });
  }
  const tail = pathname.slice(idx);
  const parts = tail.split('/');
  const decoded: string[] = [];
  for (const part of parts) {
    let segment: string;
    try {
      segment = decodeURIComponent(part);
    } catch {
      throw new CloudError('INVALID_PATH', 'Malformed percent-encoding in kit file path', {
        status: 400,
        applied: false,
      });
    }
    if (!segment || segment === '.' || segment === '..' || segment.includes('/') || segment.includes('\\')) {
      throw new CloudError('INVALID_PATH', 'Kit file path contains invalid segments or traversal', {
        status: 400,
        applied: false,
      });
    }
    decoded.push(segment);
  }
  return decoded.join('/');
}

/**
 * Guest-accessible, read-only public Game Catalog sub-router (mounted at both `/api/games` and `/motion-api/games`).
 * Zero authentication required for browsing, filtering, cover images, and official kit downloads.
 */
export function createGameCatalogRoutes(deps: GameCatalogRoutesDeps): Hono {
  const app = new Hono();
  const { gameCatalog, logger } = deps;

  app.onError((error, c) => {
    if (isCloudError(error)) {
      return c.json(error.toJSON(), error.status as ContentfulStatusCode);
    }
    logger?.error('Unhandled game catalog route error', { error, path: c.req.path });
    return c.json({ code: 'INTERNAL_ERROR', error: 'Internal server error' }, 500);
  });

  const handleList = async (c: {
    req: {
      method: string;
      query: (key: string) => string | undefined;
      header: (key: string) => string | undefined;
    };
  }) => {
    const q = c.req.query('q') ?? c.req.query('query') ?? undefined;
    const genre = c.req.query('genre') || undefined;
    const style = c.req.query('style') || undefined;
    const setting = c.req.query('setting') || undefined;
    const orientation = c.req.query('orientation') || undefined;
    const tag = c.req.query('tag') || undefined;
    const topEarning = parseOptionalBool(c.req.query('topEarning'));
    const offset = parseOptionalInt(c.req.query('offset'), 'offset');
    const limit = parseOptionalInt(c.req.query('limit'), 'limit');

    const payload = await gameCatalog.listTemplates({
      q,
      genre,
      style,
      setting,
      orientation,
      tag,
      topEarning,
      offset,
      limit,
    });
    return buildPublicJsonResponse(payload, c.req.header('if-none-match'), c.req.method === 'HEAD');
  };

  // 1. Public catalog list (`GET /motion-api/games`, `GET /motion-api/games/catalog`, and `/api/games*`)
  app.get('/', handleList);
  app.get('/catalog', handleList);

  // 2. Official 4 kits listing & read-only file download (registered BEFORE `/:id` so `kits` never shadows)
  app.get('/kits', async (c) => {
    const kits = await gameCatalog.listKits();
    return buildPublicJsonResponse(
      { schemaVersion: 1, total: kits.length, kits },
      c.req.header('if-none-match'),
      c.req.method === 'HEAD',
    );
  });

  app.get('/kits/:kitId', async (c) => {
    const kit = await gameCatalog.getKit(c.req.param('kitId'));
    return buildPublicJsonResponse({ kit, ...kit }, c.req.header('if-none-match'), c.req.method === 'HEAD');
  });

  app.get('/kits/:kitId/*', async (c) => {
    const kitId = c.req.param('kitId') ?? '';
    const relativePath = extractKitSubpath(c.req.url, kitId);
    const file = await gameCatalog.readKitFile(kitId, relativePath);
    if (matchesIfNoneMatch(c.req.header('if-none-match'), file.etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: file.etag,
          'Cache-Control': KIT_FILE_CACHE_CONTROL,
          Vary: 'Origin',
        },
      });
    }
    return new Response(c.req.method === 'HEAD' ? null : new Uint8Array(file.bytes), {
      status: 200,
      headers: {
        'Content-Type': file.mimeType,
        'Content-Length': String(file.sizeBytes),
        ETag: file.etag,
        'Cache-Control': KIT_FILE_CACHE_CONTROL,
        Vary: 'Origin',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  // 3. Public official template cover image (+ backwards-compatible `/play/cover.webp` alias)
  const handleCover = async (c: {
    req: {
      method: string;
      param: (key: string) => string;
      header: (key: string) => string | undefined;
    };
  }) => {
    const cover = await gameCatalog.readCover(c.req.param('id'));
    if (matchesIfNoneMatch(c.req.header('if-none-match'), cover.etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: cover.etag,
          'Cache-Control': COVER_CACHE_CONTROL,
          Vary: 'Origin',
        },
      });
    }
    return new Response(c.req.method === 'HEAD' ? null : new Uint8Array(cover.bytes), {
      status: 200,
      headers: {
        'Content-Type': cover.mimeType,
        'Content-Length': String(cover.sizeBytes),
        ETag: cover.etag,
        'Cache-Control': COVER_CACHE_CONTROL,
        Vary: 'Origin',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  };

  app.get('/:id/cover', handleCover);
  app.get('/:id/play/cover.webp', handleCover);

  // 4. Public official template detail (rejects the 3 withdrawn IDs with 404)
  app.get('/:id', async (c) => {
    const game = await gameCatalog.getTemplate(c.req.param('id'));
    return buildPublicJsonResponse(
      {
        game,
        ...game,
        playOrigin: gameCatalog.playOrigin,
      },
      c.req.header('if-none-match'),
      c.req.method === 'HEAD',
    );
  });

  return app;
}

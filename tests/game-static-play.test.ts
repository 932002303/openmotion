import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import {
  assertDistinctCookielessPlayOrigin,
  auditStaticGameFiles,
  buildGameBundleObjectKey,
  buildGameBundleUrl,
  buildStaticGamePlayUrl,
  cacheControlForStaticGamePath,
  contentTypeForStaticGamePath,
  deflateZip,
  HISTORICAL_503_COMMUNITY_GAME_IDS,
  includedGameBundlePath,
  prepareStaticPlayHtml,
  sha256Hex,
  TOP_EARNING_TAG,
  WITHDRAWN_GAME_TEMPLATE_IDS,
} from '../shared/game-static-play.ts';
import { readProjectZip } from '../shared/project-zip.ts';
import { packageInRepoGameTemplates } from '../scripts/package-in-repo-game-templates.ts';
import { bundleDownloadTimeoutMs, deployStaticGamePlay, withUploadRetries } from '../scripts/deploy-static-game-play.ts';
import { verifyStaticGameTemplates } from '../scripts/verify-static-game-templates.ts';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(async () => {
  await Promise.all(tempDirs.map(dir => rm(dir, { recursive: true, force: true })));
});

function makeLfsPointer(realBytes: Buffer): Buffer {
  const hash = sha256Hex(realBytes);
  return Buffer.from(
    `version https://git-lfs.github.com/spec/v1\noid sha256:${hash}\nsize ${realBytes.length}\n`,
    'utf8',
  );
}

describe('shared/game-static-play contract & helpers', () => {
  test('enforces cookieless static play origin isolation and canonical URL format', () => {
    const url = buildStaticGamePlayUrl('https://play.opengame-static.example/', 'catch-goose-3d', {
      appOrigin: 'https://app.example.test',
    });
    assert.equal(url, 'https://play.opengame-static.example/games/catch-goose-3d/index.html');

    // Reject same host as APP_PUBLIC_ORIGIN
    assert.throws(() =>
      assertDistinctCookielessPlayOrigin('https://app.example.test', 'https://app.example.test'),
    );

    // Reject subdomain of APP_PUBLIC_ORIGIN (parent-domain cookies could bleed)
    assert.throws(() =>
      assertDistinctCookielessPlayOrigin('https://play.app.example.test', 'https://app.example.test'),
    );

    // Allow distinct loopback ports for local dev/testing
    const local = assertDistinctCookielessPlayOrigin('http://127.0.0.1:4299', 'http://127.0.0.1:4173');
    assert.equal(local.origin, 'http://127.0.0.1:4299');
    assert.throws(() =>
      assertDistinctCookielessPlayOrigin('http://127.0.0.1:4173', 'http://127.0.0.1:4173'),
    );

    // Reject withdrawn templates from static playable URL construction
    for (const withdrawnId of WITHDRAWN_GAME_TEMPLATE_IDS) {
      assert.throws(() =>
        buildStaticGamePlayUrl('https://play.opengame-static.example', withdrawnId),
      );
    }
  });

  test('deflateZip is deterministic and round-trips through readProjectZip', () => {
    const payloadA = Buffer.from('a'.repeat(2048), 'utf8');
    const payloadB = Buffer.from('{"id":"demo"}', 'utf8');
    const zip1 = deflateZip([
      { name: 'z.txt', data: payloadA },
      { name: 'game.json', data: payloadB },
    ]);
    const zip2 = deflateZip([
      { name: 'game.json', data: payloadB },
      { name: 'z.txt', data: payloadA },
    ]);
    assert.deepEqual(zip1, zip2, 'ZIP bytes must be deterministic regardless of input entry order');
    assert(zip1.length < payloadA.length, 'Repetitive payload should be deflate-compressed');

    const files = readProjectZip(zip1);
    assert.equal(files.size, 2);
    assert.deepEqual(files.get('z.txt'), payloadA);
    assert.deepEqual(files.get('game.json'), payloadB);
  });

  test('includedGameBundlePath excludes dotfiles and publish/trailer dirs', () => {
    assert.equal(includedGameBundlePath('index.html'), true);
    assert.equal(includedGameBundlePath('assets/hero.webp'), true);
    assert.equal(includedGameBundlePath('.DS_Store'), false);
    assert.equal(includedGameBundlePath('assets/.hidden'), false);
    assert.equal(includedGameBundlePath('publish/meta.json'), false);
    assert.equal(includedGameBundlePath('trailer/clip.mp4'), false);
    assert.equal(includedGameBundlePath('../escape.js'), false);
  });

  test('prepareStaticPlayHtml injects viewport, touch guard, and Cocos chunk guard idempotently', () => {
    const raw = [
      '<!doctype html>',
      '<html>',
      '<head><title>Cocos Demo</title></head>',
      '<body>',
      '<script src="src/system.bundle.js"></script>',
      '</body>',
      '</html>',
    ].join('\n');

    const first = prepareStaticPlayHtml(raw);
    assert.equal(first.injectedViewport, true);
    assert.equal(first.injectedTouchGuard, true);
    assert.equal(first.injectedCocosGuard, true);

    const html1 = first.html.toString('utf8');
    assert(html1.includes('name="viewport"'));
    assert(html1.includes('data-om-static-touch-guard="1"'));
    assert(html1.includes('data-om-cocos-chunk-guard="1"'));

    // Second pass must be a strict no-op (byte-identical)
    const second = prepareStaticPlayHtml(first.html);
    assert.equal(second.injectedViewport, false);
    assert.equal(second.injectedTouchGuard, false);
    assert.equal(second.injectedCocosGuard, false);
    assert.deepEqual(second.html, first.html);
  });

  test('auditStaticGameFiles catches static hosting issues and ignores HTML comments', () => {
    const goodFiles = new Map<string, Buffer>([
      ['game.json', Buffer.from(JSON.stringify({ id: 'ok-game', cover: 'cover.webp', tags: [TOP_EARNING_TAG], orientation: 'portrait' }))],
      ['cover.webp', Buffer.from('RIFF....WEBP')],
      ['style.css', Buffer.from('body { margin: 0; }')],
      ['index.html', Buffer.from([
        '<!doctype html><html><head>',
        '<meta name="viewport" content="width=device-width,initial-scale=1">',
        '<!--<link rel="apple-touch-icon" href=".png" />-->',
        '<link rel="stylesheet" href="style.css">',
        '</head><body></body></html>',
      ].join('\n'))],
    ]);
    const okAudit = auditStaticGameFiles('ok-game', goodFiles);
    assert.equal(okAudit.ok, true, okAudit.errors.join('; '));
    assert.equal(okAudit.stats.isTopEarning, true);
    assert.equal(okAudit.stats.orientation, 'portrait');

    const brokenFiles = new Map<string, Buffer>([
      ['game.json', Buffer.from(JSON.stringify({ id: 'wrong-id', cover: 'missing.webp' }))],
      ['assets/sprite.webp', makeLfsPointer(Buffer.from('real-image-bytes'))],
      ['index.html', Buffer.from([
        '<!doctype html><html><head>',
        '<meta http-equiv="X-Frame-Options" content="DENY">',
        '<script src="/abs/root.js"></script>',
        '<script src="./does-not-exist.js"></script>',
        '<script>if (window.top !== window.self) top.location = location.href; fetch("/motion-api/games/x");</script>',
        '</head><body></body></html>',
      ].join('\n'))],
    ]);
    const badAudit = auditStaticGameFiles('broken-game', brokenFiles);
    assert.equal(badAudit.ok, false);
    const joined = badAudit.errors.join('\n');
    assert(joined.includes('Unhydrated Git LFS pointer'));
    assert(joined.includes('game.json id mismatch'));
    assert(joined.includes('Missing cover'));
    assert(joined.includes('Missing <meta name="viewport">'));
    assert(joined.includes('X-Frame-Options'));
    assert(joined.includes('frame-busting'));
    assert(joined.includes('non-static internal API'));
    assert(joined.includes('Broken root-absolute asset path'));
    assert(joined.includes('Missing local asset'));
  });

  test('contentTypeForStaticGamePath & cacheControlForStaticGamePath map assets accurately', () => {
    assert.equal(contentTypeForStaticGamePath('index.html'), 'text/html; charset=utf-8');
    assert.equal(contentTypeForStaticGamePath('assets/bundle/0f.cconb'), 'application/octet-stream');
    assert.equal(contentTypeForStaticGamePath('assets/model.glb'), 'model/gltf-binary');
    assert.equal(contentTypeForStaticGamePath('assets/0f.json.part0'), 'application/octet-stream');
    assert.equal(cacheControlForStaticGamePath('games/demo/index.html'), 'public, max-age=300, must-revalidate');
    assert.equal(cacheControlForStaticGamePath('games/demo/assets/bg-abcdef12.jpg'), 'public, max-age=31536000, immutable');
  });
});

describe('packaging, static deploy, and verification scripts end-to-end', () => {
  test('packages in-repo templates with LFS hydration, unpacks R2 bundles, verifies live static server', async () => {
    const root = await makeTempDir('opengame-static-e2e-');
    const templatesDir = path.join(root, 'templates', 'games');
    const fallbackDir = path.join(root, 'fallback-games');
    const packOutDir = path.join(root, 'pack-out');
    const stageOutDir = path.join(root, 'stage-out');
    const cacheDir = path.join(root, 'zip-cache');
    const downloadsIndexPath = path.join(root, 'templates', 'game-downloads.json');
    const communityPath = path.join(root, 'more-games.json');

    await mkdir(templatesDir, { recursive: true });
    await mkdir(fallbackDir, { recursive: true });

    // 1. In-repo template with one Git LFS pointer hydrated via fallbackDir
    const realHeroSprite = Buffer.from('WEBP-REAL-SPRITE-BYTES-1234567890');
    const inRepoDir = path.join(templatesDir, 'tidebreaker');
    await mkdir(path.join(inRepoDir, 'assets'), { recursive: true });
    await writeFile(path.join(inRepoDir, 'game.json'), JSON.stringify({ id: 'tidebreaker', cover: 'cover.webp', orientation: 'landscape' }));
    await writeFile(path.join(inRepoDir, 'cover.webp'), Buffer.from('WEBP-COVER'));
    await writeFile(path.join(inRepoDir, 'assets', 'hero.webp'), makeLfsPointer(realHeroSprite));
    await writeFile(path.join(inRepoDir, 'index.html'), '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><img src="assets/hero.webp"></body></html>');

    await mkdir(path.join(fallbackDir, 'tidebreaker', 'assets'), { recursive: true });
    await writeFile(path.join(fallbackDir, 'tidebreaker', 'assets', 'hero.webp'), realHeroSprite);

    // 2. R2-hosted Cocos Creator template (TOP赚钱)
    const hostedZip = deflateZip([
      { name: 'game.json', data: Buffer.from(JSON.stringify({ id: 'catch-goose-3d', cover: 'cover.webp', tags: [TOP_EARNING_TAG], orientation: 'portrait' })) },
      { name: 'cover.webp', data: Buffer.from('WEBP-GOOSE') },
      { name: 'src/system.bundle.js', data: Buffer.from('window.System = { register(){}, instantiate(){} };') },
      { name: 'index.html', data: Buffer.from('<!doctype html><html><head><title>Goose</title></head><body><script src="src/system.bundle.js"></script></body></html>') },
    ]);
    const hostedLock = { sha256: sha256Hex(hostedZip), bytes: hostedZip.length };

    const hostedCardDir = path.join(templatesDir, 'catch-goose-3d');
    await mkdir(hostedCardDir, { recursive: true });
    await writeFile(path.join(hostedCardDir, 'game.json'), JSON.stringify({ id: 'catch-goose-3d', cover: 'cover.webp', tags: [TOP_EARNING_TAG], orientation: 'portrait' }));
    await writeFile(path.join(hostedCardDir, 'cover.webp'), Buffer.from('WEBP-GOOSE'));

    // 3. Withdrawn template (must be excluded everywhere)
    const withdrawnDir = path.join(templatesDir, 'school-tycoon-3d');
    await mkdir(withdrawnDir, { recursive: true });
    await writeFile(path.join(withdrawnDir, 'game.json'), JSON.stringify({ id: 'school-tycoon-3d', cover: 'cover.webp' }));
    await writeFile(path.join(withdrawnDir, 'cover.webp'), Buffer.from('WEBP-WITHDRAWN'));

    await writeFile(downloadsIndexPath, JSON.stringify({
      schemaVersion: 1,
      games: {
        'catch-goose-3d': hostedLock,
        'school-tycoon-3d': { sha256: 'a'.repeat(64), bytes: 1234 },
      },
    }, null, 2));

    // Step A: Package in-repo templates (dry-run + staged)
    const packDry = await packageInRepoGameTemplates({
      templatesDir,
      downloadsIndexPath,
      fallbackSourceDir: fallbackDir,
      outputDir: packOutDir,
      publish: false,
    });
    assert.equal(packDry.dryRun, true);
    assert.equal(packDry.listedCount, 2);
    assert.equal(packDry.withdrawnCount, 1);
    assert.equal(packDry.inRepoCount, 1);
    assert.equal(packDry.unifiedListedCount, 2);
    assert.equal(packDry.packaged[0].hydratedLfsFiles, 1);
    assert.equal(packDry.packaged[0].action, 'staged');
    assert.equal(Object.hasOwn(packDry.unifiedManifest.games, 'tidebreaker'), true);
    assert.equal(Object.hasOwn(packDry.unifiedManifest.games, 'catch-goose-3d'), true);
    assert.equal(Object.hasOwn(packDry.unifiedManifest.games, 'school-tycoon-3d'), false);

    // Step B: Test --publish idempotent upload with mocked CDN + R2 uploader
    const cdnStore = new Map<string, Buffer>([
      [buildGameBundleUrl(hostedLock.sha256, 'https://cdn.example'), hostedZip],
    ]);
    const uploadedKeys: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const body = cdnStore.get(url);
      if (!body) return new Response(null, { status: 404 });
      if (init?.method === 'HEAD') {
        return new Response(null, { status: 200, headers: { 'content-length': String(body.length) } });
      }
      return new Response(new Uint8Array(body), { status: 200, headers: { 'content-length': String(body.length) } });
    };

    const pubFirst = await packageInRepoGameTemplates({
      templatesDir,
      downloadsIndexPath,
      fallbackSourceDir: fallbackDir,
      bundleOrigin: 'https://cdn.example',
      publish: true,
      r2Endpoint: 'https://acct.r2.cloudflarestorage.com',
      r2Bucket: 'open-design-releases',
      fetcher: mockFetch,
      uploadObject: async ({ key, bytes }) => {
        uploadedKeys.push(key);
        cdnStore.set(`https://cdn.example/${key}`, bytes);
      },
    });
    assert.equal(pubFirst.packaged[0].action, 'uploaded');
    assert.deepEqual(uploadedKeys, [buildGameBundleObjectKey(pubFirst.packaged[0].sha256)]);

    // Second publish run must skip upload (already-on-cdn)
    const pubSecond = await packageInRepoGameTemplates({
      templatesDir,
      downloadsIndexPath,
      fallbackSourceDir: fallbackDir,
      bundleOrigin: 'https://cdn.example',
      publish: true,
      r2Endpoint: 'https://acct.r2.cloudflarestorage.com',
      r2Bucket: 'open-design-releases',
      fetcher: mockFetch,
      uploadObject: async () => {
        throw new Error('Should not re-upload immutable zip already on CDN');
      },
    });
    assert.equal(pubSecond.packaged[0].action, 'already-on-cdn');

    // Step C: Stage pure-static playable site (in-repo + R2-hosted)
    const deployFirst = await deployStaticGamePlay({
      templatesDir,
      downloadsIndexPath,
      fallbackSourceDir: fallbackDir,
      outputDir: stageOutDir,
      cacheDir,
      bundleOrigin: 'https://cdn.example',
      playOrigin: 'https://play.static-example.test',
      appOrigin: 'https://app.example.test',
      fetcher: mockFetch,
    });
    assert.equal(deployFirst.dryRun, true);
    assert.equal(deployFirst.selectedTotal, 2);
    assert.equal(deployFirst.stagedTemplates, 2);
    assert.equal(deployFirst.skippedUnchangedTemplates, 0);
    assert.deepEqual(deployFirst.withdrawnExcluded, ['school-tycoon-3d']);

    const stagedGooseHtml = await readFile(path.join(stageOutDir, 'games', 'catch-goose-3d', 'index.html'), 'utf8');
    assert(stagedGooseHtml.includes('data-om-cocos-chunk-guard="1"'));
    assert(stagedGooseHtml.includes('name="viewport"'));
    const headersFile = await readFile(path.join(stageOutDir, '_headers'), 'utf8');
    assert(headersFile.includes('X-Content-Type-Options: nosniff'));

    // Second deploy run must skip both unchanged templates idempotently
    const uploadedStaticKeys: { key: string; contentType: string; cacheControl: string }[] = [];
    const deploySecond = await deployStaticGamePlay({
      templatesDir,
      downloadsIndexPath,
      fallbackSourceDir: fallbackDir,
      outputDir: stageOutDir,
      cacheDir,
      bundleOrigin: 'https://cdn.example',
      playOrigin: 'https://play.static-example.test',
      appOrigin: 'https://app.example.test',
      upload: true,
      r2Endpoint: 'https://acct.r2.cloudflarestorage.com',
      r2Bucket: 'opengame-static-play',
      fetcher: mockFetch,
      uploadFile: async ({ key, contentType, cacheControl }) => {
        uploadedStaticKeys.push({ key, contentType, cacheControl });
      },
    });
    assert.equal(deploySecond.dryRun, false);
    assert.equal(deploySecond.stagedTemplates, 0);
    assert.equal(deploySecond.skippedUnchangedTemplates, 2);
    assert(uploadedStaticKeys.some(item => item.key === 'games/catch-goose-3d/index.html' && item.contentType === 'text/html; charset=utf-8'));
    assert(uploadedStaticKeys.some(item => item.key === 'manifest.json'));
    assert.equal(deploySecond.skippedUnchangedFiles, 0);
    // Assets go first, entry pages next and the manifest last, so a live page never references a missing file.
    const firstEntryIndex = uploadedStaticKeys.findIndex(item => item.key.endsWith('/index.html'));
    assert(firstEntryIndex > 0);
    assert(uploadedStaticKeys.slice(firstEntryIndex).every(item => item.key.endsWith('/index.html') || item.key === 'manifest.json'));
    assert.equal(uploadedStaticKeys.at(-1)?.key, 'manifest.json');

    // A re-run against a bucket that already holds identical objects only refreshes the manifest.
    const remoteEtags = new Map<string, string>();
    for (const item of uploadedStaticKeys) {
      if (item.key === 'manifest.json') continue;
      const data = await readFile(path.join(stageOutDir, item.key));
      remoteEtags.set(item.key, createHash('md5').update(data).digest('hex'));
    }
    const listedPrefixes: string[][] = [];
    const reuploadedKeys: string[] = [];
    const deployThird = await deployStaticGamePlay({
      templatesDir,
      downloadsIndexPath,
      fallbackSourceDir: fallbackDir,
      outputDir: stageOutDir,
      cacheDir,
      bundleOrigin: 'https://cdn.example',
      playOrigin: 'https://play.static-example.test',
      appOrigin: 'https://app.example.test',
      upload: true,
      r2Endpoint: 'https://acct.r2.cloudflarestorage.com',
      r2Bucket: 'opengame-static-play',
      fetcher: mockFetch,
      listRemoteEtags: async ({ prefixes }) => {
        listedPrefixes.push(prefixes);
        return remoteEtags;
      },
      uploadFile: async ({ key }) => {
        reuploadedKeys.push(key);
      },
    });
    assert.deepEqual(listedPrefixes, [['games/catch-goose-3d/', 'games/tidebreaker/']]);
    assert.deepEqual(reuploadedKeys, ['manifest.json']);
    assert.equal(deployThird.uploadedFiles, 1);
    assert.equal(deployThird.skippedUnchangedFiles, remoteEtags.size);

    // Step D: Verify community 503 guard catches historical 503 IDs, then passes when cleaned
    const [sample503Id] = [...HISTORICAL_503_COMMUNITY_GAME_IDS];
    await writeFile(communityPath, JSON.stringify([{ id: sample503Id, url: 'https://broken.vercel.app/' }]));
    const failCommunityReport = await verifyStaticGameTemplates({
      templatesDir,
      downloadsIndexPath,
      fallbackSourceDir: fallbackDir,
      stagedDir: stageOutDir,
      communityManifestPath: communityPath,
    });
    assert.equal(failCommunityReport.ok, false);
    assert(failCommunityReport.errors.some(err => err.includes(sample503Id)));

    await writeFile(communityPath, JSON.stringify([{ id: 'good-community-game', url: 'https://good.example/' }]));

    // Step E: Spin up a real local cookieless static HTTP server and run full --check-live verification
    const server = createServer(async (req, res) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const rel = reqUrl.pathname.replace(/^\/+/, '');
      const full = path.join(stageOutDir, rel);
      try {
        const data = await readFile(full);
        res.writeHead(200, {
          'Content-Type': contentTypeForStaticGamePath(rel),
          'Cache-Control': cacheControlForStaticGamePath(rel),
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert(addr && typeof addr === 'object');
    const localPlayOrigin = `http://127.0.0.1:${addr.port}`;

    try {
      const passReport = await verifyStaticGameTemplates({
        templatesDir,
        downloadsIndexPath,
        fallbackSourceDir: fallbackDir,
        stagedDir: stageOutDir,
        communityManifestPath: communityPath,
        playOrigin: localPlayOrigin,
        appOrigin: 'http://127.0.0.1:4173',
        checkLive: true,
        checkLiveAssets: true,
        expectListedCount: 2,
        expectTopEarningCount: 1,
      });
      assert.equal(passReport.ok, true, passReport.errors.join('; '));
      assert.equal(passReport.summary.auditedInRepoCount, 1);
      assert.equal(passReport.summary.auditedStagedCount, 2);
      assert.equal(passReport.summary.checkedLiveCount, 2);
      assert.equal(passReport.summary.checkedLiveAssetCount, 2);
      assert.equal(passReport.summary.checkedWithdrawnLiveCount, WITHDRAWN_GAME_TEMPLATE_IDS.size);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }

    // Step F: Verify transient network retries, HTTPS edge security headers, and withdrawn-404 guard
    let transientCalls = 0;
    const httpsHeaders = {
      'content-type': 'text/html; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cross-origin-resource-policy': 'cross-origin',
    };
    const retryFetcher: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/games/school-tycoon-3d/') || url.includes('/games/arrow-pop-clear/') || url.includes('/games/shaman-block-pop/')) {
        return new Response(null, { status: 404 });
      }
      if (url.includes('/games/tidebreaker/index.html') && transientCalls < 1) {
        transientCalls += 1;
        throw new Error('simulated transient network reset');
      }
      if (init?.method === 'HEAD') {
        return new Response(null, { status: 200, headers: httpsHeaders });
      }
      return new Response('<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body></body></html>', {
        status: 200,
        headers: httpsHeaders,
      });
    };
    const httpsPass = await verifyStaticGameTemplates({
      templatesDir,
      downloadsIndexPath,
      fallbackSourceDir: fallbackDir,
      communityManifestPath: communityPath,
      playOrigin: 'https://play.static-example.test',
      appOrigin: 'https://app.example.test',
      checkLive: true,
      retries: 3,
      retryDelayMs: 1,
      fetcher: retryFetcher,
    });
    assert.equal(httpsPass.ok, true, httpsPass.errors.join('; '));
    assert.equal(transientCalls, 1);

    // Missing Transform Rule security header or leaked withdrawn game must fail
    const badEdgeFetcher: typeof fetch = async input => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/games/school-tycoon-3d/')) {
        return new Response('leaked', { status: 200 });
      }
      if (url.includes('/games/arrow-pop-clear/') || url.includes('/games/shaman-block-pop/')) {
        return new Response(null, { status: 404 });
      }
      return new Response('<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    };
    const httpsFail = await verifyStaticGameTemplates({
      templatesDir,
      downloadsIndexPath,
      fallbackSourceDir: fallbackDir,
      communityManifestPath: communityPath,
      playOrigin: 'https://play.static-example.test',
      appOrigin: 'https://app.example.test',
      checkLive: true,
      retries: 1,
      retryDelayMs: 0,
      fetcher: badEdgeFetcher,
    });
    assert.equal(httpsFail.ok, false);
    assert(httpsFail.errors.some(err => err.includes('missing X-Content-Type-Options: nosniff')));
    assert(httpsFail.errors.some(err => err.includes('Withdrawn template school-tycoon-3d must return HTTP 404')));
  });
});

describe('static deploy download budget', () => {
  test('gives large bundles time for a slow link while keeping a two-minute floor', () => {
    assert.equal(bundleDownloadTimeoutMs(0), 120_000);
    assert.equal(bundleDownloadTimeoutMs(64_000), 121_000);
    // A 31 MB game needs about eight minutes at 64 KB/s on top of the floor.
    assert(bundleDownloadTimeoutMs(31_000_000) >= 120_000 + 484_000);
  });
});

describe('static deploy upload retries', () => {
  test('retries a reset connection and gives up with the last cause after the budget', async () => {
    let calls = 0;
    const value = await withUploadRetries('Upload games/x/index.html', async () => {
      calls += 1;
      if (calls < 3) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      return 'ok';
    }, 6, 1);
    assert.equal(value, 'ok');
    assert.equal(calls, 3);

    let failures = 0;
    await assert.rejects(
      withUploadRetries('Upload games/y/index.html', async () => {
        failures += 1;
        throw new Error('still down');
      }, 3, 1),
      (error: Error) => error.message === 'Upload games/y/index.html failed after 3 attempts'
        && (error.cause as Error).message === 'still down',
    );
    assert.equal(failures, 3);
  });
});

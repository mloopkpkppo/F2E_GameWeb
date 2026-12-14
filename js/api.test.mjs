import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler, cached, normalizePrice } from './api.mjs';
import { loadAssets } from './server.mjs';
import { catalog, isSteamGame } from './catalog.js';
import { saleCountdown } from './home-data.js';

test('popular ranking uses current counts, filters to catalog, and sorts top five', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      `<script id="valve-ssr-data" type="application/json">${JSON.stringify({
        renderContext: {
          queryData: JSON.stringify({
            queries: [
              {
                queryKey: ['ChartsMostPlayedByConcurrent'],
                state: {
                  dataUpdatedAt: 1797000000000,
                  data: {
                    rgRanks: [
                      {
                        itemKey: { appid: catalog[0].id },
                        nConcurrentInGame: 24,
                        nPeakInGame: 99999,
                      },
                      { itemKey: { appid: 999999999 }, nConcurrentInGame: 99999 },
                      { itemKey: { appid: catalog[1].id }, nConcurrentInGame: 50 },
                      { itemKey: { appid: catalog[2].id }, nConcurrentInGame: '100' },
                    ],
                  },
                },
              },
            ],
          }),
        },
      })}</script>`,
    );
  try {
    const response = await createHandler()(new Request('https://test/api/popular'));
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).rows, [
      { id: catalog[1].id, players: 50 },
      { id: catalog[0].id, players: 24 },
    ]);
  } finally {
    globalThis.fetch = original;
  }
});

test('seasonal countdown switches to the end time and then the next sale', () => {
  assert.deepEqual(saleCountdown(Date.parse('2026-12-17T17:59:59Z')).values, [0, 0, 0, 1]);
  assert.equal(saleCountdown(Date.parse('2026-12-17T18:00:00Z')).active, true);
  assert.equal(saleCountdown(Date.parse('2027-01-04T18:00:00Z')).name, '春季特賣 2027');
  assert.equal(saleCountdown(Date.parse('2027-07-09T00:00:00Z')), null);
});

test('catalog price requests use one bounded batch, retain unpriced games, and reject invalid offsets', async () => {
  const old = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls++;
    const u = new URL(url);
    const ids = u.searchParams.get('appids').split(',').map(Number);
    assert.ok(ids.length <= 24);
    assert.ok(ids.every((id) => catalog.some((g) => g.id === id && isSteamGame(g))));
    assert.equal(u.searchParams.get('filters'), 'price_overview');
    return Response.json(
      Object.fromEntries(
        ids.map((id, index) => [
          id,
          {
            success: true,
            data:
              index === 0
                ? {
                    price_overview: {
                      currency: 'TWD',
                      initial: 10000,
                      final: 5000,
                      discount_percent: 50,
                    },
                  }
                : [],
          },
        ]),
      ),
    );
  };
  try {
    const handler = createHandler();
    assert.equal((await handler(new Request('https://test/api/catalog?offset=-1'))).status, 400);
    assert.equal(calls, 0);
    const first = await (await handler(new Request('https://test/api/catalog?offset=0'))).json();
    assert.equal(first.games.length, Math.min(24, catalog.length));
    assert.equal(first.total, catalog.length);
    assert.equal(first.nextOffset, catalog.length > 24 ? 24 : null);
    assert.equal(first.games[0].price.final, 5000);
    assert.equal(first.games[1].price, null);
    assert.equal(calls, 1);
    const lastOffset = Math.floor((catalog.length - 1) / 24) * 24;
    const last = await (
      await handler(new Request('https://test/api/catalog?offset=' + lastOffset))
    ).json();
    assert.equal(last.nextOffset, null);
    assert.deepEqual(
      last.games.map((g) => g.id),
      catalog.slice(lastOffset).map((g) => g.id),
    );
    const external = catalog.filter((game) => !isSteamGame(game));
    assert.equal(catalog.length, 479);
    assert.equal(new Set(catalog.map((g) => g.id)).size, catalog.length);
    assert.equal(external.length, 215);
    assert.equal(catalog.filter((g) => g.id >= 500000000016).length, 200);
    const seen = last.games.filter((game) => !isSteamGame(game));
    assert.ok(seen.length > 0);
    assert.ok(seen.every((game) => game.price === null && game.status === 'external'));
    const before = calls;
    assert.equal(
      (await handler(new Request('https://test/api/game/' + external[0].id))).status,
      404,
    );
    assert.equal(calls, before);
    const past = await (
      await handler(new Request('https://test/api/catalog?offset=' + catalog.length))
    ).json();
    assert.deepEqual(past.games, []);
    assert.equal(past.nextOffset, null);
  } finally {
    globalThis.fetch = old;
  }
});

test('separate pages support direct navigation, refresh, and HTML files without a catch-all fallback', async () => {
  const handler = createHandler(await loadAssets());
  for (const [route, page] of [
    ['/', 'home'],
    ['/games', 'games'],
    ['/minigames', 'minigames'],
    ['/deals', 'deals'],
    ['/account', 'account'],
  ]) {
    const response = await handler(new Request('https://test' + route));
    assert.equal(response.status, 200, route);
    const html = await response.text();
    assert.match(html, new RegExp('data-page="' + page + '"'));
    assert.equal((html.match(/<h1\b/g) || []).length, 1, route + ' has one page title');
    assert.doesNotMatch(html, /href="#(?:indie|deals|community|account)"/);
    assert.doesNotMatch(html, /href="\/community"/);
    assert.doesNotMatch(html, /href="\/indie"/);
    if (page !== 'deals') assert.doesNotMatch(html, /id="deals-grid"/);
  }
  for (const route of ['/indie', '/indie/', '/indie.html']) {
    const response = await handler(new Request('https://test' + route));
    assert.equal(response.status, 308);
    assert.equal(response.headers.get('location'), '/games?filter=indie');
  }
  const trailing = await handler(new Request('https://test/games/?filter=saved'));
  assert.equal(trailing.status, 308);
  assert.equal(trailing.headers.get('location'), '/games?filter=saved');
  assert.equal((await handler(new Request('https://test/no-such-page'))).status, 404);
  for (const route of ['/community', '/community/', '/community.html']) {
    const response = await handler(new Request('https://test' + route));
    assert.equal(response.status, 308);
    assert.equal(response.headers.get('location'), '/games');
  }
});
test('missing price is unknown, not free; prices remain integer minor units', () => {
  assert.equal(normalizePrice({}), null);
  assert.equal(normalizePrice({ is_free: true }).free, true);
  assert.deepEqual(
    normalizePrice({
      price_overview: { currency: 'TWD', initial: 39800, final: 19900, discount_percent: 50 },
    }),
    { free: false, currency: 'TWD', initial: 39800, final: 19900, discount: 50 },
  );
});
test('cache coalesces requests and returns last success on upstream outage', async () => {
  let calls = 0;
  const loader = async () => {
    calls++;
    return { count: 42 };
  };
  const values = await Promise.all([cached('test1', loader, 1000), cached('test1', loader, 1000)]);
  assert.equal(calls, 1);
  assert.equal(values[0].count, 42);
  const hit = await cached(
    'test1',
    () => {
      throw Error();
    },
    2000,
  );
  assert.equal(hit.stale, false);
  const stale = await cached(
    'test1',
    () => {
      throw Error();
    },
    700000,
  );
  assert.equal(stale.count, 42);
  assert.equal(stale.stale, true);
});
test('unlisted ids, malformed paths, writes and source files are blocked', async () => {
  const h = createHandler({ '/index.html': { body: '<!doctype html>', type: 'text/html' } });
  assert.equal((await h(new Request('http://test/api/game/999999'))).status, 404);
  assert.equal((await h(new Request('http://test/api/game/413150abc'))).status, 404);
  assert.equal((await h(new Request('http://test/api/catalog', { method: 'POST' }))).status, 405);
  assert.equal((await h(new Request('http://test/js/server.mjs'))).status, 404);
  assert.equal((await h(new Request('http://test/.openai/hosting.json'))).status, 404);
  const page = await h(new Request('http://test/'));
  assert.equal(page.status, 200);
  assert.match(page.headers.get('Content-Security-Policy'), /object-src 'none'/);
});

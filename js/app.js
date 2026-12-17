import { catalog, gamePlatforms, isSteamGame } from './catalog.js';
import { setupNavigation } from './navigation.js';
import { minigames } from './minigames.js';
import { deployment, sitePath, apiPath } from './site-config.js';
import { saleCountdown } from './home-data.js';
const $ = (s) => document.querySelector(s);
const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const validId = (id) => catalog.some((g) => g.id === Number(id));
let page = document.body.dataset.page;
let viewVersion = 0;
function readStorage(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}
function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    toast('瀏覽器無法保存資料，請確認儲存空間或隱私設定。');
    return false;
  }
}
function readSaved() {
  const stored = readStorage('pq-saved', []);
  return new Set(Array.isArray(stored) ? stored.filter(validId).map(Number) : []);
}
let saved = readSaved();
let favoritesMode = deployment.apiOrigin ? 'guest' : 'loading';
let favoriteAccount = null;
let favoriteBusy = false;
let favoriteLoad = 0;
// 只接收遊戲編號，不從網址接收 SteamID 或登入憑證。
if (!deployment.apiOrigin && location.hash.startsWith('#local-favorites=')) {
  try {
    const ids = JSON.parse(decodeURIComponent(location.hash.slice('#local-favorites='.length)));
    if (Array.isArray(ids) && ids.length <= catalog.length) {
      sessionStorage.setItem('pq-import-saved', JSON.stringify(ids.filter(validId).map(Number)));
    }
  } catch {}
  history.replaceState(null, '', location.pathname + location.search);
}

function importCandidates() {
  let transferred = [];
  try {
    transferred = JSON.parse(sessionStorage.getItem('pq-import-saved')) || [];
  } catch {}
  return [
    ...new Set([
      ...readSaved(),
      ...(Array.isArray(transferred) ? transferred.filter(validId).map(Number) : []),
    ]),
  ].filter((id) => !saved.has(id));
}

function renderFavoritesBanner() {
  const main = document.querySelector('#main-content');
  if (!main) return;
  let banner = main.querySelector('.favorites-banner');
  if (!banner) {
    banner = document.createElement('aside');
    banner.className = 'favorites-banner container';
    banner.setAttribute('aria-label', '收藏同步狀態');
    main.prepend(banner);
  }
  const account = deployment.apiOrigin ? deployment.apiOrigin + '/account' : '/account';
  const local = [...readSaved()];
  const transfer =
    deployment.apiOrigin && local.length
      ? '#local-favorites=' + encodeURIComponent(JSON.stringify(local))
      : '';
  if (deployment.apiOrigin) {
    $('#steam-nav').href = account + transfer;
    const cloudSaved = $('#saved-nav');
    cloudSaved.href = deployment.apiOrigin + '/games?filter=saved' + transfer;
    cloudSaved.innerHTML =
      '<span aria-hidden="true">♡</span> 帳號收藏 ↗<b id="saved-count" hidden></b>';
  }
  if (favoritesMode === 'cloud') {
    const candidates = importCandidates();
    banner.innerHTML = `<span role="status">帳號收藏 ${saved.size} 款 · 已同步</span><div><a class="text-link" href="/games?filter=saved">查看收藏 →</a>${candidates.length ? `<button class="button outline" data-import-saved ${favoriteBusy ? 'disabled' : ''}>匯入本機收藏（${candidates.length} 款）</button>` : ''}</div>`;
  } else if (favoritesMode === 'loading') {
    banner.innerHTML = '<span role="status">正在確認帳號收藏…</span>';
  } else if (favoritesMode === 'error') {
    banner.innerHTML =
      '<span role="status">帳號收藏暫時無法讀取。</span><button class="button outline" data-retry-favorites>重新讀取</button>';
  } else {
    banner.innerHTML = `<span>收藏儲存在此瀏覽器</span><a class="text-link" href="${esc(account + transfer)}">登入 Steam，同步收藏 →</a>`;
  }
}

async function loadFavorites() {
  const revision = ++favoriteLoad;
  if (deployment.apiOrigin) {
    favoritesMode = 'guest';
    saved = readSaved();
    render();
    return;
  }
  favoritesMode = 'loading';
  favoriteAccount = null;
  saved = new Set();
  render();
  updateDialogSave();
  try {
    const response = await fetch('/api/me/favorites', { cache: 'no-store' });
    if (revision !== favoriteLoad) return;
    if (response.status === 401) {
      favoritesMode = 'guest';
      saved = readSaved();
    } else {
      if (!response.ok) throw Error();
      const data = await response.json();
      if (revision !== favoriteLoad) return;
      favoriteAccount = data.steamid;
      saved = new Set(data.ids.filter(validId));
      favoritesMode = 'cloud';
    }
  } catch {
    if (revision !== favoriteLoad) return;
    favoritesMode = 'error';
  }
  render();
  updateDialogSave();
}

async function changeCloudFavorites(path, body, message) {
  if (favoriteBusy || favoritesMode !== 'cloud') return;
  const account = favoriteAccount;
  favoriteBusy = true;
  render();
  updateDialogSave();
  try {
    const response = await fetch(path, {
      method: path.endsWith('/import') ? 'POST' : 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Favorites-Account': account },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
    if (!response.ok) {
      if (response.status === 409) {
        toast('登入帳號已變更，已重新讀取目前帳號的收藏。');
        await loadFavorites();
        return;
      }
      if (response.status === 401) {
        toast('登入已過期，請重新登入 Steam。');
        await loadFavorites();
        return;
      }
      throw Error();
    }
    const data = await response.json();
    if (favoriteAccount !== account || data.steamid !== account) {
      await loadFavorites();
      return;
    }
    saved = new Set(data.ids.filter(validId));
    if (path.endsWith('/import')) {
      try {
        sessionStorage.removeItem('pq-import-saved');
      } catch {}
    }
    toast(message);
  } catch {
    toast('收藏同步結果未確認，請重新讀取後確認。');
  } finally {
    favoriteBusy = false;
    render();
    updateDialogSave();
  }
}
let games = catalog.map((g) => ({ ...g, price: null })),
  gamePage = 1,
  dealsPage = 1,
  type = 'all',
  query = '',
  genre = 'all',
  platform = 'all',
  sort = 'random',
  activeId = null,
  previousFocus = null,
  detailToken = 0;
const details = new Map();
let ownedGames = null,
  libraryValue = null,
  libraryLimit = 25,
  currentUser = null;
let toastTimer;
function toast(text) {
  $('#toast').textContent = text;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('#toast').hidden = true), 3200);
}
function money(value, currency = 'TWD') {
  try {
    return new Intl.NumberFormat('zh-TW', {
      style: 'currency',
      currency,
      maximumFractionDigits: currency === 'TWD' ? 0 : 2,
    }).format(value / 100);
  } catch {
    return (value / 100).toFixed(2) + ' ' + currency;
  }
}
function priceHTML(p) {
  if (!p) return '<span class="price-unavailable">價格暫未取得</span>';
  return /* HTML */ `<span class="price"
    >${p.discount ? /* HTML */ `<span class="discount">-${esc(p.discount)}%</span><del>${esc(money(p.initial, p.currency))}</del>` : ''}<strong
      >${p.free ? '免費遊玩' : esc(money(p.final, p.currency))}</strong
    ></span
  >`;
}
function saveButton(g) {
  return /* HTML */ `<button
    class="save-button ${saved.has(g.id) ? 'saved' : ''}"
    data-save="${g.id}"
    ${favoriteBusy || ['loading', 'error'].includes(favoritesMode) ? 'disabled' : ''}
    aria-pressed="${saved.has(g.id)}"
    aria-label="${saved.has(g.id) ? '取消收藏' : '收藏'} ${esc(g.name)}"
  >
    ${saved.has(g.id) ? '♥' : '♡'}
  </button>`;
}
function steamIcon() {
  return /* HTML */ `<svg
    class="platform-icon"
    viewBox="0 0 24 24"
    width="28"
    height="28"
    role="img"
    aria-label="Steam"
  >
    <title>Steam</title>
    <circle cx="12" cy="12" r="12" fill="currentColor" />
    <g fill="none" stroke="var(--surface)" stroke-width="1.7" stroke-linecap="round">
      <path d="M0.8 13.3 8 16.4l6.6-7.2" />
      <path d="m1 16.5 6.4 2.8" />
      <circle cx="16.2" cy="7.8" r="4.3" />
      <circle cx="8.5" cy="17.2" r="3.3" />
    </g>
    <circle cx="16.2" cy="7.8" r="2.7" fill="var(--surface)" />
  </svg>`;
}
const platformNames = {
  steam: 'Steam',
  ps5: 'PlayStation 5',
  switch: 'Nintendo Switch',
  riot: 'Riot Client',
  battle: 'Battle.net',
  launcher: '官方啟動器',
  epic: 'Epic Games Store',
  gog: 'GOG Galaxy',
};
const platformShapes = {
  ps5: '<path d="M8 2v17l3 2V4l2 1v7c4 2 7 1 7-3V7c0-2-2-4-5-5L8 0zM6 14l-4 2c-2 1-2 3 1 4l4 1v-3l-3-1 2-1zm6 4 6-2c2-1 4 0 2 1l-8 3v3l9-3c4-2 3-4 0-5l-3-1-6 2z" />',
  switch:
    '<path d="M10 1H7A6 6 0 0 0 1 7v10a6 6 0 0 0 6 6h3V1zm-2 2v18H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4zM14 1v22h3a6 6 0 0 0 6-6V7a6 6 0 0 0-6-6zM6 7a1.8 1.8 0 1 0 0 3.6A1.8 1.8 0 0 0 6 7zm12 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z" fill-rule="evenodd"/>',
  riot: '<path d="M2 7 14 2l8 4-3 13-5 2-2-4-8-1zm4 1 1 5 2-1-1-5zm4-2 1 6 2-1-1-6zm4-1 1 7 2-1-1-6z" fill-rule="evenodd"/>',
  battle:
    '<g fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="12" rx="11" ry="4.5" transform="rotate(45 12 12)"/><ellipse cx="12" cy="12" rx="11" ry="4.5" transform="rotate(-45 12 12)"/><circle cx="12" cy="12" r="2"/></g>',
  launcher:
    '<path d="M3 3h18v14H3zM1 19h22v2H1z" fill="none" stroke="currentColor" stroke-width="2"/><path d="m10 6 6 4-6 4z"/>',
  gog: '<path d="M2 2h20v20H2z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M6 7h5v2H8v6h3v-2H9v-2h4v6H6zm9 0h3v2h-3zm0 4h3v6h-3z"/>',
  epic: '<path d="M3 2h18v17l-9 4-9-4zM7 6v11h4v-2H9v-2h2v-2H9V8h2V6zm6 0v11h2v-4h3V6zm2 2h1v3h-1z" fill-rule="evenodd"/>',
};
function platformIcons(game) {
  return `<span class="platform-icons">${gamePlatforms(game)
    .map((platform) => {
      if (platform === 'steam') return steamIcon();
      const name =
        platform === 'ps5' && game.ps5Compatibility ? 'PS5（PS4 相容）' : platformNames[platform];
      return `<svg class="platform-icon" viewBox="0 0 24 24" width="28" height="28" role="img" aria-label="${esc(name)}" fill="currentColor"><title>${esc(name)}</title>${platformShapes[platform]}</svg>`;
    })
    .join('')}</span>`;
}
function card(g) {
  return /* HTML */ `<article class="game-card">
    <div class="card-image">
      <img
        src="${esc(sitePath(g.image || '/images/' + g.id + '.jpg'))}"
        alt="${esc(g.name)} 遊戲封面"
        width="460"
        height="215"
        loading="lazy"
      />
      <div class="card-labels">
        ${g.indie ? '<span class="label purple">' + (g.solo ? '個人開發' : '獨立遊戲') + '</span>' : ''}
        ${isSteamGame(g) && ownedGames?.some((x) => x.id === g.id) ? '<span class="label owned-label">已擁有</span>' : ''}
      </div>
    </div>
    ${saveButton(g)}
    <div class="card-content">
      <h3>${esc(g.name)}</h3>
      <p class="card-subtitle">${esc(g.zh)}</p>
      <div class="card-tags">
        <span>${esc(g.genre)}</span>${g.indie ? '<span>Indie</span>' : ''}
      </div>
      <div class="card-bottom">${platformIcons(g)}${isSteamGame(g) ? priceHTML(g.price) : ''}</div>
    </div>
    <button
      class="card-open"
      data-open="${g.id}"
      aria-label="查看 ${esc(g.name)} 遊戲介紹"
    ></button>
  </article>`;
}
function renderPagination(pagination, current, total, type) {
  if (!pagination) return;
  pagination.hidden = total <= 1;
  const key = `${type}:${current}:${total}`;
  if (pagination.dataset.renderKey === key) return;
  pagination.dataset.renderKey = key;
  const hadFocus = pagination.contains(document.activeElement);
  const firstVisible = Math.max(1, Math.min(current - 3, total - 9));
  const lastVisible = Math.min(total, firstVisible + 9);
  const numbers = Array.from({ length: lastVisible - firstVisible + 1 }, (_, i) => {
    const number = firstVisible + i;
    return /* HTML */ `<button
      type="button"
      class="page-number"
      data-${type}-page="${number}"
      aria-label="第 ${number} 頁"
      ${number === current ? 'aria-current="page"' : ''}
    >
      ${number}
    </button>`;
  }).join('');
  pagination.innerHTML = /* HTML */ ` <div class="page-controls">
      <div class="page-arrows page-arrows-start">
        <button
          type="button"
          class="page-number"
          data-${type}-page="1"
          aria-label="第一頁"
          title="第一頁"
          ${current === 1 ? 'disabled' : ''}
        >
          «
        </button>
        <button
          type="button"
          class="page-number"
          data-${type}-page="${current - 1}"
          aria-label="上一頁"
          title="上一頁"
          ${current === 1 ? 'disabled' : ''}
        >
          ‹
        </button>
      </div>
      <div class="page-numbers" role="group" aria-label="頁碼">${numbers}</div>
      <div class="page-arrows page-arrows-end">
        <button
          type="button"
          class="page-number"
          data-${type}-page="${current + 1}"
          aria-label="下一頁"
          title="下一頁"
          ${current === total ? 'disabled' : ''}
        >
          ›
        </button>
        <button
          type="button"
          class="page-number"
          data-${type}-page="${total}"
          aria-label="最後一頁"
          title="最後一頁"
          ${current === total ? 'disabled' : ''}
        >
          »
        </button>
      </div>
    </div>
    <form class="page-jump" data-page-jump="${type}">
      <label>
        <span>第</span>
        <input
          type="number"
          name="page"
          min="1"
          max="${total}"
          value="${current}"
          required
          aria-label="跳至頁碼"
        />
        <span>／ ${total} 頁</span>
      </label>
      <button class="button outline" type="submit">跳轉</button>
    </form>`;
  if (hadFocus && total > 1) {
    pagination.querySelector('[aria-current="page"]')?.focus({ preventScroll: true });
  }
}
function jumpTarget(form) {
  const input = form.elements.page;
  if (!input.reportValidity()) return null;
  const target = Number(input.value);
  return Number.isInteger(target) && target >= 1 && target <= Number(input.max) ? target : null;
}
let randomOrder = new Map();
const gridMarkup = new WeakMap();
let initializingPage = false;

function shuffleGames() {
  const ids = catalog.map((game) => game.id);
  for (let index = ids.length - 1; index > 0; index--) {
    const swap = Math.floor(Math.random() * (index + 1));
    [ids[index], ids[swap]] = [ids[swap], ids[index]];
  }
  randomOrder = new Map(ids.map((id, index) => [id, index]));
}

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

function revealItems(items, direction = 0, delay = 0) {
  if (reducedMotion.matches) return;
  Array.from(items).forEach((item, index) => {
    const animation = item.animate?.(
      [
        { opacity: 0, translate: `${direction * 32}px ${direction ? 12 : 32}px` },
        { opacity: 1, translate: '0 0' },
      ],
      {
        duration: 500,
        delay: delay + Math.min(index, 9) * 65,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'backwards',
      },
    );
    if (animation) animation.id = 'item-entrance';
  });
}

function revealGrid(grid, html, key, direction) {
  if (grid.dataset.renderedItems === key && gridMarkup.get(grid) === html) return;
  const changed = grid.dataset.renderedItems !== key;
  grid.dataset.renderedItems = key;
  gridMarkup.set(grid, html);
  const entrances = changed
    ? []
    : Array.from(grid.children, (card) => {
        const animation = card.getAnimations?.().find((a) => a.id === 'item-entrance');
        if (!animation?.effect || animation.currentTime === null) return null;
        return {
          time: animation.currentTime,
          frames: animation.effect.getKeyframes(),
          timing: animation.effect.getTiming(),
        };
      });
  grid.innerHTML = html;
  if (initializingPage || grid.closest('.page-slide')) return;
  if (changed) {
    revealItems(grid.children, direction);
    return;
  }
  for (const [index, card] of Array.from(grid.children).entries()) {
    const entrance = entrances[index];
    if (!entrance || reducedMotion.matches) continue;
    const replacement = card.animate(entrance.frames, entrance.timing);
    replacement.id = 'item-entrance';
    replacement.currentTime = entrance.time;
  }
}

function scrollToPage(grid) {
  grid?.scrollIntoView({ block: 'start', behavior: reducedMotion.matches ? 'instant' : 'smooth' });
}

function preserveGridScroll(grid, renderPage) {
  // 短頁至少保有上一頁的高度，避免在頁面底部翻頁時被迫上捲。
  const scrollTop = window.scrollY;
  grid.style.minBlockSize = grid.offsetHeight + 'px';
  renderPage();
  window.scrollTo({ top: scrollTop, behavior: 'instant' });
}
function changeGamePage(next) {
  if (!Number.isInteger(next) || next < 1 || next === gamePage) return;
  const direction = Math.sign(next - gamePage);
  gamePage = next;
  preserveGridScroll($('#game-grid'), () => render(direction));
}
function changeDealsPage(next) {
  if (!Number.isInteger(next) || next < 1 || next === dealsPage) return;
  const direction = Math.sign(next - dealsPage);
  dealsPage = next;
  renderDeals(direction);
  scrollToPage($('#deals-grid'));
}
function render(direction = 0) {
  $('#saved-count').textContent = saved.size;
  renderFavoritesBanner();
  const grid = $('#game-grid');
  if (!grid) return;
  const filterKey = JSON.stringify([type, platform, genre, query, sort]);
  if (grid.dataset.filterKey !== filterKey) {
    grid.dataset.filterKey = filterKey;
    grid.style.removeProperty('min-block-size');
  }
  let list = games.filter(
    (g) =>
      (type !== 'steam' || isSteamGame(g)) &&
      (platform === 'all' ||
        (platform === 'launcher'
          ? gamePlatforms(g).some((p) => ['riot', 'battle', 'launcher', 'epic', 'gog'].includes(p))
          : gamePlatforms(g).includes(platform))) &&
      (type !== 'indie' || g.indie) &&
      (type !== 'solo' || g.solo) &&
      (type !== 'saved' || saved.has(g.id)) &&
      (genre === 'all' || g.genre === genre) &&
      [g.name, g.zh, g.developer, ...(g.aliases || [])].some((x) =>
        x.toLowerCase().includes(query),
      ),
  );
  if (sort === 'random') list.sort((a, b) => randomOrder.get(a.id) - randomOrder.get(b.id));
  if (sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === 'discount')
    list.sort((a, b) => (b.price?.discount ?? -1) - (a.price?.discount ?? -1));
  if (sort === 'price')
    list.sort((a, b) => (a.price?.final ?? Infinity) - (b.price?.final ?? Infinity));
  const limit = Number($('#game-grid').dataset.limit);
  const matched = list.length;
  const perPage = 8;
  const totalPages = Math.max(1, Math.ceil(matched / perPage));
  gamePage = Math.min(gamePage, totalPages);
  if (limit > 0) list = list.slice(0, limit);
  else list = list.slice((gamePage - 1) * perPage, gamePage * perPage);
  revealGrid(grid, list.map(card).join(''), list.map((game) => game.id).join(','), direction);
  $('#empty').hidden = list.length > 0;
  renderPagination($('#game-pagination'), gamePage, totalPages, 'game');
  document.querySelectorAll('[data-type]').forEach((b) => {
    b.classList.toggle('selected', b.dataset.type === type);
    b.setAttribute('aria-pressed', String(b.dataset.type === type));
  });
}
function renderDeals(direction = 0) {
  if (!$('#deals-grid')) return;
  const matches = games
    .filter((g) => g.price?.discount > 0 && !g.stale)
    .sort((a, b) => b.price.discount - a.price.discount);
  const totalPages = Math.max(1, Math.ceil(matches.length / 6));
  dealsPage = Math.min(dealsPage, totalPages);
  const list = matches.slice((dealsPage - 1) * 6, dealsPage * 6);
  renderPagination($('#deals-pagination'), dealsPage, totalPages, 'deals');
  const html = list.length
    ? list
        .map(
          (g) =>
            /* HTML */ `<article class="deal-card">
              <div class="deal-image">
                <img
                  src="${esc(sitePath(g.image || '/images/' + g.id + '.jpg'))}"
                  alt="${esc(g.name)} 遊戲封面"
                  width="460"
                  height="215"
                  loading="lazy"
                /><span class="discount">-${g.price.discount}%</span>
              </div>
              <div class="deal-content">
                <div>
                  <h3>${esc(g.name)}</h3>
                </div>
                <span class="price"
                  ><del>${esc(money(g.price.initial, g.price.currency))}</del
                  ><strong>${esc(money(g.price.final, g.price.currency))}</strong></span
                >
              </div>
              <button
                class="card-open"
                data-open="${g.id}"
                aria-label="查看 ${esc(g.name)} 特價資訊"
              ></button>
            </article>`,
        )
        .join('')
    : '<div class="empty"><h3>目前沒有可確認的特價</h3></div>';
  revealGrid($('#deals-grid'), html, list.map((game) => game.id).join(','), direction);
}
async function loadCatalog() {
  const refresh = $('#refresh');
  if (!refresh || refresh.disabled) return;
  const version = viewVersion;
  const label = refresh.textContent;
  refresh.disabled = true;
  refresh.textContent = '更新中…';
  try {
    let offset = 0;
    do {
      const r = await fetch(apiPath('/api/catalog?offset=' + offset));
      if (!r.ok) throw new Error();
      const data = await r.json();
      if (version !== viewVersion) return;
      if (!Array.isArray(data.games)) throw new Error();
      const updates = new Map(data.games.filter((g) => validId(g.id)).map((g) => [g.id, g]));
      games = games.map((g) => updates.get(g.id) || g);
      if (data.nextOffset === null) break;
      if (!Number.isInteger(data.nextOffset) || data.nextOffset <= offset) throw new Error();
      offset = data.nextOffset;
    } while (true);
    if (games.some((g) => g.stale)) toast('部分價格尚未更新');
    render();
    renderDeals();
  } catch {
    if (version !== viewVersion) return;
    toast('Steam 暫時無法更新');
    renderDeals();
  } finally {
    if (version === viewVersion) {
      refresh.disabled = false;
      refresh.textContent = label;
    }
  }
}
function setType(value) {
  gamePage = 1;
  type = value;
  render();
}
function toggleSave(id) {
  if (!validId(id) || favoriteBusy || ['loading', 'error'].includes(favoritesMode)) return;
  if (favoritesMode === 'cloud') {
    changeCloudFavorites(
      '/api/me/favorites',
      { appid: id, saved: !saved.has(id) },
      saved.has(id) ? '已從帳號收藏移除。' : '已加入帳號收藏，可跨電腦同步。',
    );
    return;
  }
  const next = new Set(saved);
  next.has(id) ? next.delete(id) : next.add(id);
  if (!writeStorage('pq-saved', [...next])) return;
  saved = next;
  render();
  updateDialogSave();
  toast(saved.has(id) ? '已加入收藏，保存在此瀏覽器。' : '已從收藏移除。');
}
function updateDialogSave() {
  const b = $('#dialog-save');
  if (b) {
    b.disabled = favoriteBusy || ['loading', 'error'].includes(favoritesMode);
    b.textContent = saved.has(activeId) ? '♥ 已收藏' : '♡ 加入收藏';
    b.setAttribute('aria-pressed', String(saved.has(activeId)));
  }
}
const date = (t) => new Date(t * 1000).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' });
function reviewHTML(r, g) {
  const sourceLink = r.steamid
    ? /* HTML */ `<a
        class="text-link"
        href="https://steamcommunity.com/profiles/${r.steamid}/recommended/${g.id}/"
        target="_blank"
        rel="noopener noreferrer"
      >
        Steam 原文 ↗
      </a>`
    : '';
  return /* HTML */ `<article class="review-card">
    <div class="review-heading">
      <span class="${r.positive ? 'review-positive' : 'review-negative'}"
        >${r.positive ? '＋ 推薦' : '－ 不推薦'}</span
      ><span class="muted">Steam · ${esc(date(r.date))}</span>
    </div>
    <p class="review-excerpt">${esc(r.text)}</p>
    <div class="review-bottom">
      <span>評價時遊玩 ${esc(r.hours)} 小時</span>
      <div class="review-actions">
        ${r.text?.trim() ? `<a class="text-link" href="${esc('https://translate.google.com/?' + new URLSearchParams({ sl: 'auto', tl: 'zh-TW', text: r.text, op: 'translate' }))}" target="_blank" rel="noopener noreferrer" title="在 Google 翻譯開啟（新分頁）">翻譯成繁體中文 ↗</a>` : ''}
        ${sourceLink}
      </div>
    </div>
  </article>`;
}
async function getDetail(id) {
  if (details.has(id)) return details.get(id);
  const r = await fetch(apiPath('/api/game/' + id));
  if (!r.ok) throw new Error();
  const d = await r.json();
  details.set(id, d);
  return d;
}
const dialog = $('#game-dialog');
function openGame(id) {
  const g = games.find((g) => g.id === id);
  if (!g) return;
  if (!dialog.open) {
    previousFocus = document.activeElement;
    dialog.showModal();
    document.body.classList.add('modal-open');
  }
  activeId = id;
  const token = ++detailToken;
  if (!isSteamGame(g)) {
    $('#dialog-content').innerHTML = /* HTML */ `<img
        class="dialog-hero"
        src="${esc(sitePath(g.image || '/images/' + id + '.jpg'))}"
        alt="${esc(g.name)} 遊戲封面"
      />
      <div class="dialog-body">
        <div class="dialog-top">
          <div>
            <h2 id="dialog-title">${esc(g.name)}</h2>
            <p>${esc(g.zh)} · ${esc(g.genre)} · ${esc(g.developer)}</p>
          </div>
          ${platformIcons(g)}
        </div>
        <p class="dialog-description">${esc(g.description)}</p>
        <div class="dialog-actions">
          <a
            class="button primary"
            href="${esc(g.source)}"
            target="_blank"
            rel="noopener noreferrer"
            >官方網站 ↗</a
          >
          <button class="button outline" id="dialog-save" aria-pressed="false">♡ 加入收藏</button>
        </div>
      </div>`;
    dialog.scrollTop = 0;
    revealItems($('#dialog-content').children);
    updateDialogSave();
    return;
  }
  $('#dialog-content').innerHTML = /* HTML */ `<img
      class="dialog-hero"
      src="${esc(sitePath(g.image || '/images/' + id + '.jpg'))}"
      alt="${esc(g.name)} 遊戲封面"
    />
    <div class="dialog-body">
      <div class="dialog-top">
        <div>
          <span class="eyebrow lime"
            >${g.solo ? '個人開發' : g.indie ? '獨立遊戲' : 'Steam 遊戲'}</span
          >
          <h2 id="dialog-title">${esc(g.name)}</h2>
          <p>${esc(g.zh)} · ${esc(g.genre)} · ${esc(g.developer)}</p>
        </div>
        <div>
          ${platformIcons(g)}
          <div id="dialog-price">${priceHTML(g.price)}</div>
        </div>
      </div>
      <p class="dialog-description">${esc(g.description)}</p>
      <div class="dialog-actions">
        <a
          class="button primary"
          href="https://store.steampowered.com/app/${id}/?cc=tw&l=tchinese"
          target="_blank"
          rel="noopener noreferrer"
          >Steam 商店 ↗</a
        ><button class="button outline" id="dialog-save" aria-pressed="false">♡ 加入收藏</button
        ><a
          class="text-link"
          href="https://steamdb.info/app/${id}/"
          target="_blank"
          rel="noopener noreferrer"
          >查看 SteamDB ↗</a
        >
      </div>
      <div id="detail-live" role="status">
        <p class="muted">正在讀取發售資訊、在線人數與評價…</p>
      </div>
      <div id="screenshots" class="screenshots"></div>
      <h3>Steam 玩家評價</h3>
      <div id="steam-reviews" class="review-list"><p class="muted">載入中…</p></div>
    </div>`;
  dialog.scrollTop = 0;
  revealItems($('#dialog-content').children);
  updateDialogSave();
  getDetail(id)
    .then((d) => {
      if (activeId !== id || token !== detailToken) return;
      const s = d.reviewData?.summary;
      const positive =
        s && s.total_positive + s.total_negative > 0
          ? Math.round((s.total_positive / (s.total_positive + s.total_negative)) * 100)
          : null;
      const stale = d.detail?.stale || d.reviewData?.stale || d.players?.stale;
      $('#detail-live').innerHTML = /* HTML */ `<div class="detail-metrics">
          <div><span>發售日期</span><b>${esc(d.detail?.release || '暫無資料')}</b></div>
          <div>
            <span>Steam 目前遊玩人數${d.players?.stale ? '（上次資料）' : ''}</span
            ><b>${d.players ? Number(d.players.count).toLocaleString() : '暫無資料'}</b>
          </div>
          <div>
            <span>所選範圍的正面評論比例</span
            ><b
              >${positive === null ? '暫無資料' : positive + '%'}
              ${s ? /* HTML */ `<small>／${Number(s.total_reviews).toLocaleString()} 則</small>` : ''}</b
            >
          </div>
        </div>
        ${stale ? '<p class="muted">部分資料尚未更新</p>' : ''}
        ${g.descriptionSource ? '<p class="muted">介紹來源：' + esc(g.descriptionSource) + '</p>' : ''}`;
      $('#dialog-price').innerHTML = priceHTML(d.detail?.price || g.price);
      $('#screenshots').innerHTML = (d.detail?.screenshots || [])
        .map(
          (src, i) =>
            /* HTML */ `<img
              src="${esc(src)}"
              alt="${esc(g.name)} 遊戲截圖 ${i + 1}"
              loading="lazy"
            />`,
        )
        .join('');
      $('#steam-reviews').innerHTML = d.reviewData?.reviews.length
        ? d.reviewData.reviews.map((r) => reviewHTML(r, g)).join('')
        : /* HTML */ `<p class="muted">
            暫無可顯示的評論，請前往
            <a
              class="text-link"
              href="https://store.steampowered.com/app/${id}/#app_reviews_hash"
              target="_blank"
              rel="noopener noreferrer"
              >Steam 查看 ↗</a
            >
          </p>`;
      revealItems([
        $('#detail-live'),
        ...$('#screenshots').children,
        ...$('#steam-reviews').children,
      ]);
    })
    .catch(() => {
      if (activeId !== id || token !== detailToken) return;
      $('#detail-live').textContent = 'Steam 資料暫時無法取得，仍可閱讀介紹或前往商店。';
      $('#steam-reviews').textContent = '評論暫時無法取得。';
    });
}
document.addEventListener('click', (e) => {
  const dealButton = e.target.closest('[data-deals-page]');
  if (dealButton && !dealButton.disabled) {
    changeDealsPage(Number(dealButton.dataset.dealsPage));
    return;
  }
  if (e.target.closest('[data-retry-favorites]')) {
    loadFavorites();
    return;
  }
  if (e.target.closest('[data-import-saved]')) {
    changeCloudFavorites(
      '/api/me/favorites/import',
      { ids: importCandidates() },
      '本機收藏已匯入目前的 Steam 帳號。',
    );
    return;
  }
  const paginationButton = e.target.closest('[data-game-page]');
  if (paginationButton && !paginationButton.disabled) {
    changeGamePage(Number(paginationButton.dataset.gamePage));
    return;
  }
  const save = e.target.closest('[data-save]');
  if (save) {
    toggleSave(Number(save.dataset.save));
    return;
  }
  const open = e.target.closest('[data-open]');
  if (open) {
    openGame(Number(open.dataset.open));
    return;
  }
  const chip = e.target.closest('[data-type]');
  if (chip) {
    setType(chip.dataset.type);
    return;
  }
  if (e.target.closest('#dialog-save')) toggleSave(activeId);
  if (e.target.closest('#load-library')) loadLibrary();
  if (e.target.closest('#more-library')) {
    libraryLimit += 25;
    renderLibrary();
  }
  if (e.target.closest('#retry-account')) loadAccount();
});
document.addEventListener('submit', (e) => {
  const form = e.target.closest('[data-page-jump]');
  if (form) {
    e.preventDefault();
    const next = jumpTarget(form);
    if (form.dataset.pageJump === 'game') changeGamePage(next);
    if (form.dataset.pageJump === 'deals') changeDealsPage(next);
    return;
  }
  if (e.target.matches('form[action="/auth/steam/logout"]')) {
    try {
      sessionStorage.removeItem('pq-owned');
    } catch {}
    return;
  }
});
function bindPageControls() {
  if ($('#mini-search')) {
    const miniGrid = $('#mini-grid');
    const miniPageSize = 8;
    let miniPage = 1;
    const filterMinigames = (direction = 0) => {
      const query = $('#mini-search').value.trim().toLowerCase();
      const category = $('#mini-category').value;
      const matches = minigames.filter(
        (g) =>
          (category === 'all' ||
            (category === 'tsuyatt' ? g.creator === 'tsuyatt' : g.category === category)) &&
          [g.name, g.original, g.creator, g.description].join(' ').toLowerCase().includes(query),
      );
      const totalPages = Math.max(1, Math.ceil(matches.length / miniPageSize));
      miniPage = Math.min(miniPage, totalPages);
      renderPagination($('#mini-pagination'), miniPage, totalPages, 'mini');
      const list = matches.slice((miniPage - 1) * miniPageSize, miniPage * miniPageSize);
      const html =
        list
          .map(
            (g) =>
              /* HTML */ ` <article class="mini-card">
                <a
                  href="${esc(g.url)}"
                  target="_blank"
                  rel="noopener noreferrer"
                  tabindex="-1"
                  aria-hidden="true"
                  ><img
                    src="${esc(sitePath(g.image))}"
                    alt=""
                    width="1200"
                    height="630"
                    loading="lazy"
                /></a>
                <div class="mini-card-content">
                  <div class="mini-card-tags">
                    <span class="label purple">${esc(g.category)}</span>
                  </div>
                  <p class="mini-creator">${esc(g.creator)}</p>
                  <h2>${esc(g.name)}</h2>
                  <a
                    class="button outline"
                    href="${esc(g.url)}"
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="在原站開啟 ${esc(g.name)}（新分頁）"
                    >到原站玩 ↗</a
                  >
                </div>
              </article>`,
          )
          .join('') ||
        '<div class="empty"><h2>沒有符合的遊戲</h2><p>試試其他關鍵字或分類。</p></div>';
      revealGrid(miniGrid, html, list.map((game) => game.url).join('|'), direction);
    };
    function resetMiniPage() {
      miniPage = 1;
      miniGrid.style.removeProperty('min-block-size');
      filterMinigames();
    }
    $('#mini-search').addEventListener('input', resetMiniPage);
    $('#mini-category').addEventListener('change', resetMiniPage);
    function changeMiniPage(next) {
      if (!Number.isInteger(next) || next < 1 || next === miniPage) return;
      const direction = Math.sign(next - miniPage);
      miniPage = next;
      preserveGridScroll(miniGrid, () => filterMinigames(direction));
    }
    $('#mini-pagination').addEventListener('click', (event) => {
      const button = event.target.closest('[data-mini-page]');
      if (!button || button.disabled) return;
      changeMiniPage(Number(button.dataset.miniPage));
    });
    $('#mini-pagination').addEventListener('submit', (event) => {
      event.preventDefault();
      changeMiniPage(jumpTarget(event.target));
    });
    filterMinigames();
  }
  $('#search')?.addEventListener('input', (e) => {
    gamePage = 1;
    query = e.target.value.trim().toLowerCase();
    render();
  });
  if ($('#genre')) {
    $('#genre').innerHTML += [...new Set(catalog.map((g) => g.genre))]
      .map((g) => /* HTML */ `<option>${esc(g)}</option>`)
      .join('');
  }
  $('#platform')?.addEventListener('change', (e) => {
    gamePage = 1;
    platform = e.target.value;
    render();
  });
  $('#genre')?.addEventListener('change', (e) => {
    gamePage = 1;
    genre = e.target.value;
    render();
  });
  $('#sort')?.addEventListener('change', (e) => {
    gamePage = 1;
    sort = e.target.value;
    if (sort === 'random') shuffleGames();
    render();
  });
  $('#reset-filters')?.addEventListener('click', () => {
    query = '';
    genre = 'all';
    platform = 'all';
    sort = 'random';
    if ($('#search')) $('#search').value = '';
    if ($('#genre')) $('#genre').value = 'all';
    if ($('#platform')) $('#platform').value = 'all';
    if ($('#sort')) $('#sort').value = 'random';
    setType('all');
  });
  $('#refresh')?.addEventListener('click', loadCatalog);
}
$('#close-dialog').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', (e) => {
  if (e.target === dialog) {
    const b = dialog.getBoundingClientRect();
    if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
      dialog.close();
  }
});
dialog.addEventListener('close', () => {
  activeId = null;
  detailToken++;
  document.body.classList.remove('modal-open');
  const id = previousFocus?.dataset?.open;
  const replacement = id ? document.querySelector(`[data-open="${id}"]`) : null;
  if (previousFocus?.isConnected) previousFocus.focus();
  else replacement?.focus();
});
document.addEventListener('keydown', (e) => {
  if (
    e.key === '/' &&
    $('#search') &&
    !dialog.open &&
    !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)
  ) {
    e.preventDefault();
    $('#search').focus();
    $('#explore').scrollIntoView();
  }
});
async function loadAccount() {
  const box = $('#account-content');
  if (!box) return;
  const version = viewVersion;
  try {
    const c = await fetch('/auth/steam/config', { cache: 'no-store' });
    if (!c.ok) throw Error();
    const config = await c.json();
    if (version !== viewVersion) return;
    if (!config.loginReady) {
      box.innerHTML = /* HTML */ `
        <div class="account-card">
          <div class="avatar-placeholder pixel" aria-hidden="true">＋</div>
          <div>
            <h3>Steam 登入準備中</h3>
            <p>這個版本已預留登入與個人資料介面，網站管理者需要先完成後端登入設定。</p>
            <p class="fine-print">你仍可直接使用遊戲探索與收藏。</p>
          </div>
        </div>
      `;
      return;
    }
    const r = await fetch('/api/me', { cache: 'no-store' });
    if (!r.ok) throw Error();
    const d = await r.json();
    if (version !== viewVersion) return;
    if (!d.authenticated) {
      box.innerHTML = /* HTML */ `<div class="account-card">
        <div class="avatar-placeholder pixel" aria-hidden="true">P1</div>
        <div>
          <h3>使用 Steam 帳號登入</h3>
          <p>
            登入後可查看
            SteamID。${config.profileReady ? '還能讀取暱稱、頭像，以及公開的遊戲庫。' : '暱稱、頭像與遊戲庫將在網站管理者設定 API Key 後開放。'}
          </p>
          <a class="button primary steam-login" href="/auth/steam" target="_top"
            >使用 Steam 登入 ↗</a
          >
          <p class="fine-print">前往 Steam 官方網站驗證，本站不會要求你的 Steam 密碼。</p>
        </div>
      </div>`;
    } else {
      currentUser = d.user;
      $('#steam-nav').textContent = d.user.name ? '我的 Steam' : 'Steam 已登入';
      const status =
        {
          key_required:
            'Steam 身分已驗證。管理者尚未設定 API Key，暱稱、頭像與遊戲庫暫時無法讀取。',
          unavailable: 'Steam 身分已驗證，但個人資料暫時無法讀取，請稍後再試。',
          ok: '已連接 Steam。可選擇讀取公開的遊戲庫，查看已擁有的作品。',
        }[d.profileStatus] || '已連接 Steam。';
      const avatar = d.user.avatar
        ? /* HTML */ `<img
            class="player-avatar"
            src="${esc(d.user.avatar)}"
            alt="Steam 玩家頭像"
            width="88"
            height="88"
          />`
        : '<div class="avatar-placeholder pixel" aria-hidden="true">P1</div>';
      box.innerHTML = /* HTML */ `<div class="account-card">
          ${avatar}
          <div class="player-info">
            <p class="eyebrow lime">Steam 已登入</p>
            <h3>${esc(d.user.name || 'Steam 玩家')}</h3>
            <p class="steam-id">SteamID：${esc(d.user.steamid)}</p>
            <p>${esc(status)}</p>
            <div class="account-actions">
              <a
                class="text-link"
                href="${esc(d.user.profileUrl)}"
                target="_blank"
                rel="noopener noreferrer"
                >Steam 個人檔案 ↗</a
              >
              <form action="/auth/steam/logout" method="post" target="_top">
                <button class="button outline" type="submit">登出 Steam</button>
              </form>
            </div>
          </div>
        </div>
        <div class="library-panel">
          <div class="library-heading">
            <div>
              <h3>我的 Steam 遊戲庫</h3>
              <p>由你決定何時讀取。只取得 Steam 允許公開的遊戲及累積時數。</p>
            </div>
            <button
              id="load-library"
              class="button outline"
              ${!config.profileReady ? 'disabled' : ''}
            >
              讀取我的遊戲庫 ↻
            </button>
          </div>
          <div id="library-result" role="status">
            <p class="muted">
              ${config.profileReady ? '尚未讀取遊戲庫。' : '等待管理者設定 Steam Web API Key。'}
            </p>
          </div>
        </div>`;
    }
    revealItems(box.children);
    const resultParams = new URL(location.href).searchParams;
    const outcome = resultParams.get('steam_login');
    if (outcome) {
      $('#account-notice').textContent =
        {
          success: 'Steam 登入成功。',
          cancelled: '你已取消 Steam 登入，可以繼續瀏覽。',
          failed:
            {
              state_missing:
                'Steam 登入返回時沒有收到驗證 Cookie。請在同一瀏覽器開啟網站並重新登入；若持續發生，請檢查網站的 Cookie 設定。',
              state_invalid:
                '這次登入的驗證資料已過期或失效。請從本站重新按 Steam 登入，並在 10 分鐘內完成。',
              state_mismatch: '登入資料與這次操作不一致。請關閉其他登入分頁，再從本站重新登入。',
              assertion_invalid:
                'Steam 回傳的登入資料未通過安全檢查。請重新登入；若持續發生，請將查詢編號提供給網站管理者。',
              steam_unavailable: '網站暫時無法連上 Steam 驗證服務，請稍後重新登入。',
              steam_rejected:
                'Steam 未確認這次登入。請從本站重新登入，避免重新整理先前的登入回呼頁面。',
              storage_unavailable: '網站的登入驗證儲存服務暫時異常，請將查詢編號提供給網站管理者。',
              callback_used: '這次登入回呼已經使用過。請回到本站重新按 Steam 登入。',
              session_failed: '網站無法建立登入狀態，請將查詢編號提供給網站管理者。',
            }[resultParams.get('reason')] || 'Steam 登入未通過驗證，請從本站重新登入。',
        }[outcome] || '';
      const reference = resultParams.get('ref') || '';
      if (outcome === 'failed' && /^[0-9a-f-]{36}$/.test(reference))
        $('#account-notice').textContent += ' 查詢編號：' + reference;
      const clean = new URL(location.href);
      clean.searchParams.delete('steam_login');
      clean.searchParams.delete('reason');
      clean.searchParams.delete('ref');
      history.replaceState(null, '', clean.pathname + clean.search + clean.hash);
    }
  } catch {
    if (version !== viewVersion) return;
    box.innerHTML =
      '<div class="account-card"><div><h3>暫時無法確認登入狀態</h3><p>遊戲探索仍可使用，請稍後再試。</p><button class="button outline" id="retry-account">重新確認</button></div></div>';
  }
}
document.addEventListener(
  'error',
  (event) => {
    if (event.target instanceof HTMLImageElement && event.target.matches('.library-cover img'))
      event.target.remove();
  },
  true,
);
function renderLibrary() {
  if (!ownedGames) return;
  const totalMinutes = ownedGames.reduce((sum, g) => sum + (g.minutes || 0), 0);
  const number = (value) => value.toLocaleString('zh-TW');
  const valueText = libraryValue?.priced
    ? 'NT$ ' + (libraryValue.total / 100).toLocaleString('zh-TW', { maximumFractionDigits: 2 })
    : libraryValue?.done && !ownedGames.length
      ? 'NT$ 0'
      : '尚無估值';
  $('#library-result').innerHTML = /* HTML */ ` <div class="library-stats">
      <div class="library-stat-count">
        <span>已擁有遊戲</span><strong>${number(ownedGames.length)}<small> 款</small></strong>
        <span>Steam 可見遊戲庫</span>
      </div>
      <div class="library-stat-time">
        <span>總遊玩時數</span
        ><strong>${number(Math.floor(totalMinutes / 60))}<small> 小時</small></strong>
        <span>另 ${number(totalMinutes % 60)} 分鐘</span>
      </div>
      <div class="library-stat-value">
        <span>台灣商店現價估值${libraryValue?.priced < ownedGames.length ? '（部分）' : ''}</span
        ><strong>${valueText}</strong>
        <span
          >${libraryValue?.failed ? '部分報價未完成' : libraryValue?.done ? `${number(libraryValue.priced)} 款已取得報價` : '報價查詢中'}</span
        >
      </div>
    </div>
    <div class="library-valuation-status" role="status">
      ${libraryValue?.failed ? '部分報價讀取失敗，可重新讀取遊戲庫重試。' : libraryValue?.done ? `已完成報價查詢；${number(libraryValue.priced)} 款有報價，${number(libraryValue.unpriced)} 款無報價。` : `正在查詢報價：${number(libraryValue?.checked || 0)} / ${number(ownedGames.length)} 款。`}
      ${!libraryValue?.done && !libraryValue?.failed ? `<progress value="${libraryValue?.checked || 0}" max="${Math.max(ownedGames.length, 1)}" aria-label="遊戲報價查詢進度"></progress>` : ''}
    </div>
    <details class="library-calculation">
      <summary>估值與時數如何計算？</summary>
      <p>
        依 Steam
        台灣商店目前售價估算，含當下折扣，非實際購買花費。免費、下架或未提供報價的作品不計入金額。時數為
        Steam 回傳的可見遊戲時數加總。
      </p>
    </details>
    ${
      ownedGames.length
        ? /* HTML */ `<div class="library-collection-heading">
              <h4>我的遊戲收藏</h4>
              <span
                >依累積遊玩時間排序 · 顯示 ${Math.min(libraryLimit, ownedGames.length)} /
                ${ownedGames.length} 款</span
              >
            </div>
            <div class="library-grid">
              ${ownedGames
                .slice(0, libraryLimit)
                .map(
                  (g, index) =>
                    /* HTML */ `<a
                      class="library-game"
                      href="https://store.steampowered.com/app/${g.id}/"
                      target="_blank"
                      rel="noopener noreferrer"
                      ><div class="library-cover">
                        <span class="library-cover-placeholder" aria-hidden="true"
                          >${esc(g.name)}</span
                        >
                        <img
                          src="https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${g.id}/header.jpg"
                          alt=""
                          width="460"
                          height="215"
                          loading="lazy"
                        />
                        ${index < 3 && g.minutes > 0 ? `<span class="library-rank">遊玩 TOP ${index + 1}</span>` : ''}
                      </div>
                      <div class="library-game-info">
                        <h5>${esc(g.name)}</h5>
                        <div class="library-game-time">
                          <span>${g.minutes ? '累積遊玩' : '尚未遊玩'}</span
                          ><strong
                            >${esc((g.minutes / 60).toLocaleString('zh-TW', { maximumFractionDigits: 1 }))}
                            小時</strong
                          >
                        </div>
                        <meter
                          min="0"
                          max="${Math.max(ownedGames[0]?.minutes || 0, 1)}"
                          value="${g.minutes}"
                          aria-label="${esc(g.name)} 相對最長遊玩時數"
                        ></meter>
                        <span class="library-store-link"
                          >前往 Steam 商店 <span aria-hidden="true">↗</span></span
                        >
                      </div></a
                    >`,
                )
                .join('')}
            </div>
            ${ownedGames.length > libraryLimit ? '<button class="button outline library-more" id="more-library">顯示更多遊戲 ↓</button>' : ''}`
        : '<p class="muted">Steam 回傳的可見遊戲數為 0，目前沒有可列出的作品。</p>'
    }`;
}
async function loadLibraryValue(version) {
  libraryValue = { total: 0, priced: 0, unpriced: 0, checked: 0, done: !ownedGames.length };
  renderLibrary();
  let offset = 0;
  try {
    while (ownedGames.length) {
      const response = await fetch('/api/me/games/value?offset=' + offset, { cache: 'no-store' });
      const data = await response.json();
      if (version !== viewVersion) return;
      if (!response.ok || data.status !== 'ok' || data.count !== ownedGames.length) throw Error();
      for (const field of ['total', 'priced', 'unpriced', 'checked'])
        libraryValue[field] += data[field];
      libraryValue.done = data.nextOffset === null;
      renderLibrary();
      if (libraryValue.done) return;
      offset = data.nextOffset;
    }
  } catch {
    if (version !== viewVersion) return;
    libraryValue.failed = true;
    renderLibrary();
  }
}
async function loadLibrary() {
  const version = viewVersion;
  const b = $('#load-library'),
    result = $('#library-result');
  b.disabled = true;
  result.textContent = '正在從 Steam 讀取遊戲庫…';
  try {
    const r = await fetch('/api/me/games', { cache: 'no-store' });
    const d = await r.json();
    if (version !== viewVersion) return;
    if (!r.ok || d.status !== 'ok') {
      result.textContent = d.message || d.error || '暫時無法取得遊戲庫。';
      return;
    }
    ownedGames = d.games;
    try {
      sessionStorage.setItem(
        'pq-owned',
        JSON.stringify({ steamid: currentUser.steamid, ids: d.games.map((game) => game.id) }),
      );
    } catch {}
    libraryLimit = 25;
    render();
    await loadLibraryValue(version);
  } catch {
    if (version !== viewVersion) return;
    result.textContent = '連線中斷，請稍後重新讀取。';
  } finally {
    b.disabled = false;
  }
}
async function restoreOwnedGames() {
  if (!$('#game-grid')) return;
  if (deployment.apiOrigin) return;
  const version = viewVersion;
  ownedGames = null;
  render();
  try {
    const response = await fetch('/api/me', { cache: 'no-store' });
    if (!response.ok) return;
    const data = await response.json();
    if (version !== viewVersion) return;
    if (!data.authenticated) {
      sessionStorage.removeItem('pq-owned');
      return;
    }
    const stored = JSON.parse(sessionStorage.getItem('pq-owned'));
    if (stored?.steamid === data.user.steamid && Array.isArray(stored.ids)) {
      ownedGames = stored.ids.filter((id) => Number.isInteger(id) && id > 0).map((id) => ({ id }));
      render();
    } else {
      sessionStorage.removeItem('pq-owned');
    }
  } catch {
    // 分頁儲存或 Steam 驗證不可用時，仍可使用一般遊戲瀏覽。
  }
}
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  loadFavorites();
  restoreOwnedGames();
  loadAccount();
});
function revealPage(main, delay = 0) {
  revealItems(
    main.querySelectorAll(
      '.section-heading, .toolbar, .filter-bar, .home-panel, .sale-calendar, .privacy-details',
    ),
    0,
    delay,
  );
  for (const grid of main.querySelectorAll('#game-grid, #mini-grid, #deals-grid')) {
    revealItems(grid.children, 0, delay + 135);
  }
}

function initializePage({ transitioning = false } = {}) {
  gamePage = 1;
  dealsPage = 1;
  page = document.body.dataset.page;
  const selected = new URLSearchParams(location.search).get('filter');
  type = ['saved', 'indie', 'solo'].includes(selected) ? selected : 'all';
  query = '';
  genre = 'all';
  platform = 'all';
  sort = 'random';
  if (page === 'games') shuffleGames();
  initializingPage = true;
  bindPageControls();
  loadFavorites();
  initializingPage = false;
  loadCatalog();
  loadAccount();
  restoreOwnedGames();
  if (page === 'home') {
    updateCountdown();
    drawRandomGame();
    loadRanking();
  }
  if (!transitioning) revealPage($('#main-content'), 100);
}

function updateCountdown() {
  const clock = $('#countdown-clock');
  if (!clock) return;
  const sale = saleCountdown();
  $('#countdown-name').textContent = sale
    ? sale.name + (sale.active ? ' · 進行中' : '')
    : '等待官方公告';
  if (!sale) {
    clock.textContent = '—';
    $('#countdown-date').textContent = '';
    return;
  }
  clock.innerHTML = sale.values
    .map(
      (value, i) =>
        `<div><strong>${String(value).padStart(2, '0')}</strong><span>${['天', '時', '分', '秒'][i]}</span></div>`,
    )
    .join('');
  $('#countdown-date').textContent =
    (sale.estimated ? '預計 ' : '') +
    (sale.active ? '結束：' : '開始：') +
    new Date(sale.target).toLocaleString('zh-TW', {
      timeZone: 'Asia/Taipei',
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }) +
    '（台灣）';
}

let randomId = null;
function drawRandomGame() {
  const result = $('#random-result');
  if (!result) return;
  const choices = catalog.filter((g) => g.id !== randomId);
  const game = choices[Math.floor(Math.random() * choices.length)];
  if (!game) return;
  randomId = game.id;
  result.innerHTML = `<button class="random-game-link" data-open="${game.id}"><img src="${esc(sitePath(game.image || '/images/' + game.id + '.jpg'))}" alt="" width="460" height="215"><span><strong>${esc(game.name)}</strong><span>${esc(game.zh)} · ${esc(game.genre)}</span></span><span aria-hidden="true">→</span></button>`;
  revealItems(result.children);
}

async function loadRanking() {
  const status = $('#ranking-status');
  const list = $('#ranking-list');
  const button = $('#ranking-refresh');
  if (!status || !list || button.disabled) return;
  button.disabled = true;
  status.textContent = '讀取 Steam 在線人數…';
  try {
    let data;
    try {
      const response = await fetch(apiPath('/api/popular'), { signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw Error();
      data = await response.json();
    } catch {
      if (!deployment.apiOrigin) throw Error();
      const response = await fetch(sitePath('/ranking.json'));
      if (!response.ok) throw Error();
      data = { ...(await response.json()), stale: true };
    }
    if (!Array.isArray(data.rows) || !data.rows.length) throw Error();
    if (!list.isConnected) return;
    list.innerHTML = data.rows
      .slice(0, 5)
      .map((row, i) => {
        const game = catalog.find((g) => g.id === row.id);
        if (!game || !Number.isSafeInteger(row.players)) return '';
        return `<li><button class="ranking-row" data-open="${game.id}"><span class="rank-number">${String(i + 1).padStart(2, '0')}</span><img src="${esc(sitePath(game.image || '/images/' + game.id + '.jpg'))}" alt="" width="120" height="56"><span class="ranking-name">${esc(game.name)}</span><strong>${row.players.toLocaleString('zh-TW')}</strong></button></li>`;
      })
      .join('');
    revealItems(list.children);
    status.textContent = data.stale ? '在線人數（上次資料）' : '在線人數';
    status.title = new Date(data.updatedAt).toLocaleString('zh-TW', {
      timeZone: 'Asia/Taipei',
      hour12: false,
    });
  } catch {
    status.textContent = '熱門排行暫時無法取得';
  } finally {
    button.disabled = false;
  }
}

setInterval(updateCountdown, 1000);
setInterval(
  () => {
    if (page === 'home') loadRanking();
  },
  10 * 60 * 1000,
);
document.addEventListener('click', (event) => {
  if (event.target.closest('#random-game')) drawRandomGame();
  if (event.target.closest('#ranking-refresh')) loadRanking();
});

setupNavigation({
  beforeChange() {
    viewVersion++;
    detailToken++;
    if (dialog.open) dialog.close();
    activeId = null;
  },
  afterChange: initializePage,
  afterTransition: (main) => revealPage(main, 70),
});

// 舊書籤仍會轉到對應路徑；一般選單改在同一份文件內切換內容。
const legacyPages = {
  '#explore': '/games',
  '#indie': '/games?filter=indie',
  '#deals': '/deals',
  '#community': '/games',
  '#account': '/account',
};
if (location.pathname === sitePath('/') && legacyPages[location.hash]) {
  const target = new URL(sitePath(legacyPages[location.hash]), location.origin);
  for (const [key, value] of new URLSearchParams(location.search)) {
    if (!target.searchParams.has(key)) target.searchParams.set(key, value);
  }
  location.replace(target.href);
} else {
  initializePage();
}

// ==UserScript==
// @name         Autodarts Stats
// @namespace    https://barthicus.github.io/autodarts-stats-install/
// @version      3.7.0
// @description  Nieoficjalne statystyki meczów Autodarts (niezależny dodatek)
// @match        https://play.autodarts.com/*
// @match        https://play.autodarts.io/*
// @run-at       document-start
// @grant        none
// @homepageURL  https://barthicus.github.io/autodarts-stats-install/
// @updateURL    https://barthicus.github.io/autodarts-stats-install/autodarts-stats.user.js
// @downloadURL  https://barthicus.github.io/autodarts-stats-install/autodarts-stats.user.js
// ==/UserScript==

(function () {
  'use strict';
  // drugi start (np. ponowne kliknięcie bookmarkletu albo dwa zainstalowane skrypty) → tylko otwórz panel
  if (window.__adstats) { if ("userscript" === 'bookmarklet') window.__adstats.open(); return; }
  if (!/(^|\.)autodarts\.(com|io)$/.test(location.hostname)) { if ("userscript" === 'bookmarklet') alert('Otwórz play.autodarts.com i kliknij zakładkę ponownie.'); return; }
  const ADS_TARGET = "userscript";
  const ADS_VERSION = "3.7.0";

// ===== src/core/util.js =====
// ---------------------------------------------------------------------------
// core/util.js – drobne helpery wspólne dla rdzenia i modułów
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Średnia zaokrąglona do liczby całkowitej (jak w oryginalnym Bob's 27); null dla pustej tablicy. */
const avg = (a) => (a.length ? Math.round(a.reduce((s, x) => s + x, 0) / a.length) : null);

/** Średnia bez zaokrąglenia; null dla pustej tablicy. */
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);

/** Data DD.MM.RR */
const fmtDate = (iso) => new Date(iso).toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', year: '2-digit' });

/** Data i godzina DD.MM.RR, GG:MM */
const fmtDateTime = (iso) => new Date(iso).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });

/** Escapowanie tekstu do wstawienia w HTML. */
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Czeka, aż cond() zwróci wartość prawdziwą (sprawdza co 250 ms); zwraca tę wartość albo null po czasie. */
async function waitFor(cond, timeoutMs) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = cond();
    if (v) return v;
    if (Date.now() >= end) return null;
    await sleep(250);
  }
}

/** Paleta używana w panelu (ciemny motyw jak Autodarts). */
const COLORS = {
  text: '#e5e7eb', muted: '#9ca3af', border: '#333', good: '#22c55e', bad: '#f87171',
  blue: '#3b82f6', amber: '#f59e0b', warn: '#fbbf24', grid: '#374151',
};

// ===== src/core/settings.js =====
// ---------------------------------------------------------------------------
// core/settings.js – ustawienia użytkownika (Ustawienia), localStorage['adstats-settings-v1']
// ---------------------------------------------------------------------------

const SETTINGS_KEY = 'adstats-settings-v1';
const SETTINGS_DEFAULTS = {
  sessionGapMin: 90,   // przerwa (min), po której zaczyna się nowa sesja
  autoSync: true,      // po wyjściu z meczu: dociągnij nowy mecz i pokaż podsumowanie
  hiddenGroups: [],    // ukryte grupy menu (id z UI_GROUPS); dane nadal się pobierają i liczą
};

function getSetting(k) {
  try { const s = JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; return s[k] != null ? s[k] : SETTINGS_DEFAULTS[k]; } catch (e) { return SETTINGS_DEFAULTS[k]; }
}
function setSetting(k, v) {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch (e) { /* ignore */ }
  s[k] = v;
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (e) { /* ignore */ }
}

// ===== src/core/auth.js =====
// ---------------------------------------------------------------------------
// core/auth.js – przechwytywanie tokenu Bearer z zapytań aplikacji
//
// Token żyje tylko w pamięci strony (w localStorage jest wyłącznie
// autodarts_refresh_token). Opakowujemy fetch i XMLHttpRequest i zapamiętujemy
// ostatni nagłówek "Authorization: Bearer …" – aplikacja sama go odświeża,
// więc zawsze mamy aktualny. Dlatego skrypt musi startować z @run-at document-start.
// ---------------------------------------------------------------------------

let auth = null;
let accountId = null;       // userId z ostatniego tokenu (zostaje po 401, zmienia się przy zmianie konta)
let onAccountChange = null; // ustawia ui.js

function setAuth(v) {
  if (v === auth) return;
  auth = v;
  const id = myUserId(), prev = accountId;
  accountId = id;
  if (prev && prev !== id && onAccountChange) onAccountChange();
}

/** userId zalogowanego konta; czeka na token (nie wymusza zapytania). */
async function currentAccount() {
  if (!accountId) await waitFor(() => accountId, 15000);
  if (!accountId) throw new Error('Nie wiem, które konto jest zalogowane. Wejdź raz w zakładkę Stats albo odśwież stronę.');
  return accountId;
}

/** Token przyjmujemy wyłącznie z zapytań do API Autodarts (nigdy z innych domen). */
function isAutodartsApi(input) {
  try { return /^https:\/\/api\.autodarts\.(com|io)(?::443)?\//i.test(String(input && input.url ? input.url : input)); } catch (e) { return false; }
}

const origFetch = window.fetch;

window.fetch = function (input, init) {
  try {
    let v = null;
    const h = init && init.headers;
    if (h) v = h instanceof Headers ? h.get('Authorization') : (h.Authorization || h.authorization);
    if (!v && input instanceof Request) v = input.headers.get('Authorization');
    if (v && v.startsWith('Bearer ') && isAutodartsApi(input)) setAuth(v);
  } catch (e) { /* ignore */ }
  return origFetch.apply(this, arguments);
};

const xhrIsApi = new WeakSet();
const origOpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (method, url) {
  if (isAutodartsApi(url)) xhrIsApi.add(this); else xhrIsApi.delete(this);
  return origOpen.apply(this, arguments);
};
const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
  if (xhrIsApi.has(this) && String(k).toLowerCase() === 'authorization' && String(v).startsWith('Bearer ')) setAuth(v);
  return origSetHeader.apply(this, arguments);
};

/** userId zalogowanego użytkownika z JWT (claim "sub"); null, jeśli nie da się odczytać. */
function myUserId() {
  try {
    const p = auth.split(' ')[1].split('.')[1];
    return JSON.parse(atob(p.replace(/-/g, '+').replace(/_/g, '/'))).sub || null;
  } catch (e) { return null; }
}

/**
 * Wymusza zapytanie aplikacji (a więc nagłówek z tokenem): przełącza SPA na chwilę
 * na /statistics/match-history?page=1 i wraca na poprzedni adres.
 */
let forcedAt = 0;
function forceAppRequest() {
  if (Date.now() - forcedAt < 10000) return; // nie częściej niż co 10 s
  forcedAt = Date.now();
  const back = location.pathname + location.search + location.hash;
  history.pushState({}, '', '/statistics/match-history?page=1');
  dispatchEvent(new PopStateEvent('popstate'));
  setTimeout(() => {
    if (back.indexOf('/statistics/match-history') !== 0) {
      history.pushState({}, '', back);
      dispatchEvent(new PopStateEvent('popstate'));
    }
  }, 1500);
}

/** Zwraca token; czeka chwilę, a jeśli się nie pojawi – wymusza zapytanie aplikacji. */
async function ensureToken(onStatus) {
  if (auth) return auth;
  onStatus && onStatus('Czekam na token logowania…');
  if (await waitFor(() => auth, 3000)) return auth;
  onStatus && onStatus('Wymuszam zapytanie aplikacji (chwilowe przejście na historię meczów)…');
  forceAppRequest();
  if (await waitFor(() => auth, 12000)) return auth;
  throw new Error('Brak tokenu. Zaloguj się w Autodarts albo wejdź raz w zakładkę Stats.');
}

// ===== src/core/api.js =====
// ---------------------------------------------------------------------------
// core/api.js – klient nieoficjalnego API (TYLKO GET) z limitem tempa
//
// Zasady, żeby nie obciążać serwerów Autodarts:
// - wszystkie zapytania idą jedno po drugim (kolejka), min. API_MIN_GAP_MS przerwy
//   (przy hurtowym pobieraniu sync.js podaje dłuższy odstęp)
// - 401: token wygasł → kasujemy go, wymuszamy nowy i ponawiamy raz
// - 429: czekamy (Retry-After albo rosnąco 5/10/20 s) i ponawiamy do 3 razy; 5xx: jedno ponowienie;
//   po 429 przez 5 min wszystkie odstępy są 3× dłuższe
// - licznik zapytań (Ustawienia)
// ---------------------------------------------------------------------------

const API_BASE = location.hostname.endsWith('.io') ? 'https://api.autodarts.io' : 'https://api.autodarts.com';
const API_MIN_GAP_MS = 500;
const API_TIMEOUT_MS = 30000; // zawieszone zapytanie nie może zablokować kolejki

let apiLast = 0;
let apiQueue = Promise.resolve();
let apiSlowUntil = 0;
const apiStats = { count: 0, since: new Date().toISOString(), last429: null };

/** GET {API_BASE}{path} → JSON. Kolejkowane globalnie; gapMs = minimalny odstęp od poprzedniego zapytania. */
function apiGet(path, onStatus, gapMs) {
  const p = apiQueue.then(() => apiDo(path, onStatus, 0, gapMs || 0));
  apiQueue = p.catch(() => {});
  return p;
}

async function apiDo(path, onStatus, attempt, gapMs) {
  if (!hasConsent(accountId)) throw new Error('Najpierw zaakceptuj ekran powitalny (otwórz panel).');
  const token = await ensureToken(onStatus);
  if (!hasConsent(accountId)) throw new Error('Zmieniono konto – otwórz panel ponownie.');
  let gap = Math.max(API_MIN_GAP_MS, gapMs);
  if (Date.now() < apiSlowUntil) gap *= 3;
  const wait = apiLast + gap - Date.now();
  if (wait > 0) await sleep(wait);
  apiLast = Date.now();
  apiStats.count++;
  const ac = typeof AbortController === 'undefined' ? null : new AbortController();
  const timer = ac && setTimeout(() => ac.abort(), API_TIMEOUT_MS);
  let r, body;
  try {
    r = await origFetch.call(window, API_BASE + path, Object.assign({ method: 'GET', headers: { Authorization: token } }, ac ? { signal: ac.signal } : {}));
    if (r.ok) body = await r.json();
  } catch (e) {
    if (e && e.name === 'AbortError') throw Object.assign(new Error('brak odpowiedzi serwera w 30 s'), { timeout: true });
    if (e && e.name === 'SyntaxError') throw Object.assign(new Error('odpowiedź nie jest JSON'), { bad: true });
    throw e;
  } finally { if (timer) clearTimeout(timer); }
  if (r.status === 401 && attempt < 1) {
    if (auth === token) auth = null;
    return apiDo(path, onStatus, attempt + 1, gapMs);
  }
  if ((r.status === 429 && attempt < 3) || (r.status >= 500 && attempt < 1)) {
    if (r.status === 429) { apiSlowUntil = Date.now() + 5 * 60 * 1000; apiStats.last429 = new Date().toISOString(); }
    const ra = parseInt(r.headers.get('Retry-After'), 10);
    const ms = ra > 0 ? ra * 1000 : 5000 * Math.pow(2, attempt);
    onStatus && onStatus('Serwer prosi o przerwę (HTTP ' + r.status + '), czekam ' + Math.round(ms / 1000) + ' s…');
    await sleep(ms);
    return apiDo(path, onStatus, attempt + 1, gapMs);
  }
  if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status + ' dla ' + path.split('?')[0]), { status: r.status });
  return body;
}

// ===== src/core/rawstore.js =====
// ---------------------------------------------------------------------------
// core/rawstore.js – trwały magazyn w IndexedDB, OSOBNA baza na konto: 'adstats-u-<userId>'
//
//   matches (keyPath id)  odchudzone odpowiedzi /stats; indeks 'variant'
//   index   (keyPath id)  mały wpis KAŻDEGO znanego meczu: { id, variant, finishedAt, createdAt, full, darts, bytes }
//                         niepobrane mają full: false oraz ewentualnie fails / retryAt / dead
//   cache   (keyPath id)  dane modułów: { id: moduleId, v, matches: { <matchId>: { at, d } } }
//   meta    (keyPath k)   'list' = { complete, page } (stan przeglądania listy), 'legacy' = migracja zrobiona
//
// Każdy mecz pobieramy z API RAZ. Synchronizacja i Aktywność czytają tylko 'index', więc duża
// historia nie wymaga ładowania wszystkich meczów do pamięci.
// Stara baza 'adstats' (do 3.0.1, wspólna dla kont) jest kopiowana raz i NIE jest kasowana.
// Bez IndexedDB nie pobieramy historii (inaczej każde przeładowanie pobierałoby to samo).
// ---------------------------------------------------------------------------

const RAW_OLD_DB = 'adstats';
const RAW_OWNER_KEY = 'adstats-legacy-owner';
const rawDbs = {}; // userId → Promise<IDBDatabase>

function rawDb(acct) {
  if (!rawDbs[acct]) {
    const p = rawOpen('adstats-u-' + acct, 1, (db) => {
      db.createObjectStore('matches', { keyPath: 'id' }).createIndex('variant', 'variant');
      db.createObjectStore('index', { keyPath: 'id' });
      db.createObjectStore('cache', { keyPath: 'id' });
      db.createObjectStore('meta', { keyPath: 'k' });
    }).then(async (db) => {
      db.onversionchange = () => { db.close(); delete rawDbs[acct]; };
      db.onclose = () => { delete rawDbs[acct]; };
      await rawMigrate(db, acct);
      return db;
    });
    rawDbs[acct] = p;
    p.catch(() => { delete rawDbs[acct]; });
  }
  return rawDbs[acct];
}

function rawOpen(name, version, upgrade) {
  return new Promise((resolve, reject) => {
    const fail = (e) => reject(new Error('Brak trwałego magazynu w przeglądarce (IndexedDB: ' + ((e && e.message) || 'niedostępne') + '). Historia nie jest pobierana.'));
    let req;
    try { req = window.indexedDB.open(name, version); } catch (e) { fail(e); return; }
    req.onupgradeneeded = () => upgrade(req.result);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => fail(req.error);
  });
}

/** Transakcja na bazie; fn(tx) może zwrócić request, którego wynik jest wynikiem całości. */
function rawTx(db, stores, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let r = null;
    tx.oncomplete = () => resolve(r ? r.result : undefined);
    tx.onabort = () => reject(tx.error || new Error('zapis w IndexedDB przerwany'));
    tx.onerror = () => reject(tx.error);
    r = fn(tx);
  });
}

const rawRead = async (acct, store, fn) => rawTx(await rawDb(acct), [store], 'readonly', (tx) => fn(tx.objectStore(store)));

const rawIndex = (acct) => rawRead(acct, 'index', (st) => st.getAll());
const rawGetMeta = (acct, k) => rawRead(acct, 'meta', (st) => st.get(k));

/** Zapisuje wpisy indeksu i (opcjonalnie) meta w JEDNEJ transakcji – albo wszystko, albo nic. */
async function rawPutIndex(acct, entries, meta) {
  await rawTx(await rawDb(acct), ['index', 'meta'], 'readwrite', (tx) => {
    for (const e of entries) tx.objectStore('index').put(e);
    if (meta) tx.objectStore('meta').put(meta);
  });
}

function rawDarts(s) {
  let n = 0;
  for (const g of s.games || []) for (const t of g.turns || []) n += (t.throws || []).filter((th) => th.entry !== 'fill_miss').length;
  return n;
}
const rawEntry = (s) => ({ id: s.id, variant: s.variant, finishedAt: s.finishedAt, createdAt: s.createdAt, full: true, darts: rawDarts(s), bytes: JSON.stringify(s).length });

/** Zapisuje pełny mecz razem z wpisem indeksu. */
async function rawPut(acct, s) {
  await rawTx(await rawDb(acct), ['matches', 'index'], 'readwrite', (tx) => {
    tx.objectStore('matches').put(s);
    tx.objectStore('index').put(rawEntry(s));
  });
}

const rawByDate = (a, b) => new Date(a.finishedAt) - new Date(b.finishedAt);

/** Pełne mecze od najstarszego; variants: null = wszystkie, albo tablica nazw wariantów. */
async function rawAll(acct, variants) {
  if (!variants) return (await rawRead(acct, 'matches', (st) => st.getAll())).sort(rawByDate);
  const out = [];
  for (const v of variants) for (const m of await rawRead(acct, 'matches', (st) => st.index('variant').getAll(v))) out.push(m);
  return out.sort(rawByDate);
}

/** Pełne mecze o podanych id, paczkami, żeby nie trzymać całej historii w pamięci. */
async function rawEach(acct, ids, onMatch) {
  for (let i = 0; i < ids.length; i += 200) {
    const reqs = [];
    await rawTx(await rawDb(acct), ['matches'], 'readonly', (tx) => { for (const id of ids.slice(i, i + 200)) reqs.push(tx.objectStore('matches').get(id)); });
    for (const r of reqs) if (r.result) onMatch(r.result);
  }
}

/** Czyj to mecz (userId) – do rozdzielenia danych kont. */
function rawOwner(s) {
  const p = (s.players || [])[s.meIdx];
  return (p && p.userId) || (s.host && s.host.id) || null;
}

/** Otwiera starą bazę 'adstats' (do 3.0.1) albo zwraca null, gdy jej nie ma (nie tworzy jej). */
function rawOpenOld() {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(RAW_OLD_DB);
    let missing = false;
    req.onupgradeneeded = () => { missing = true; req.transaction.abort(); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => (missing ? resolve(null) : reject(req.error));
  });
}

const rawOldAll = async (old) => (old && old.objectStoreNames.contains('matches') ? rawTx(old, ['matches'], 'readonly', (tx) => tx.objectStore('matches').getAll()) : []);

/**
 * Czy dane bez właściciela (stuby, stary cache) należą do konta: tak, gdy jest jedynym właścicielem
 * starej bazy, a gdy baza jest pusta – gdy jest pierwszym kontem w tej przeglądarce.
 */
function rawClaims(all, acct) {
  const owners = new Set(all.filter((m) => !m.stub).map(rawOwner));
  if (owners.size) return owners.size === 1 && owners.has(acct);
  let o = null;
  try { o = localStorage.getItem(RAW_OWNER_KEY); if (!o) localStorage.setItem(RAW_OWNER_KEY, acct); } catch (e) { /* ignore */ }
  return !o || o === acct;
}

/** Jednorazowo: stara wspólna baza 'adstats' + cache z localStorage → baza konta. Nic nie kasuje. */
async function rawMigrate(db, acct) {
  if (await rawTx(db, ['meta'], 'readonly', (tx) => tx.objectStore('meta').get('legacy'))) return;
  const old = await rawOpenOld();
  let all;
  try { all = await rawOldAll(old); } finally { if (old) old.close(); }
  const mine = all.filter((m) => !m.stub && rawOwner(m) === acct);
  const claim = rawClaims(all, acct);
  const mods = claim ? cacheLegacy() : {};
  await rawTx(db, ['matches', 'index', 'cache', 'meta'], 'readwrite', (tx) => {
    for (const m of mine) { tx.objectStore('matches').put(m); tx.objectStore('index').put(rawEntry(m)); }
    if (claim) for (const m of all) if (m.stub) tx.objectStore('index').put({ id: m.id, variant: m.variant, finishedAt: m.finishedAt, full: false });
    for (const id of Object.keys(mods)) tx.objectStore('cache').put({ id, v: mods[id].v, matches: mods[id].matches });
    tx.objectStore('meta').put({ k: 'legacy', at: new Date().toISOString(), matches: mine.length });
  });
}

/** Na wyraźne życzenie użytkownika: usuwa dane konta, razem z jego danymi w starym układzie (do 3.0.1). */
async function rawDestroy(acct) {
  const old = await rawOpenOld();
  let claim;
  try {
    const all = await rawOldAll(old);
    claim = rawClaims(all, acct);
    const ids = all.filter((m) => (m.stub ? claim : rawOwner(m) === acct)).map((m) => m.id);
    if (ids.length) await rawTx(old, ['matches'], 'readwrite', (tx) => { for (const id of ids) tx.objectStore('matches').delete(id); });
  } finally { if (old) old.close(); }
  if (claim) for (const k of [CACHE_OLD_KEY, OLD_BOBS27_KEY]) localStorage.removeItem(k);
  if (localStorage.getItem(RAW_OWNER_KEY) === acct) localStorage.removeItem(RAW_OWNER_KEY);
  const open = rawDbs[acct];
  delete rawDbs[acct];
  if (open) try { (await open).close(); } catch (e) { /* baza się nie otworzyła */ }
  await new Promise((resolve, reject) => {
    const req = window.indexedDB.deleteDatabase('adstats-u-' + acct);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error); // onblocked: inne karty zamykają bazę same (onversionchange)
  });
}

/** Liczniki do zakładki Ustawienia (z indeksu). */
async function rawSummary(acct) {
  const all = await rawIndex(acct);
  const byVariant = {};
  let bytes = 0;
  for (const m of all) {
    const k = m.variant + (m.full ? '' : ' (bez szczegółów)');
    byVariant[k] = (byVariant[k] || 0) + 1;
    bytes += m.bytes || 0;
  }
  return { count: all.length, byVariant, bytes };
}

/**
 * Import pełnych meczów z kopii zapasowej (tylko tego konta). Lista jest potem przeglądana od nowa,
 * bo nowsze mecze z pliku nie gwarantują, że znamy wszystkie starsze. Zwraca liczbę zapisanych.
 */
async function rawImport(acct, list) {
  const ok = list.filter((m) => m && m.id && m.variant && !m.stub && Array.isArray(m.games) && rawOwner(m) === acct);
  // najpierw reset listy: przerwany import nie może zostawić „znanych” meczów przy liście uznanej za pełną
  await rawPutIndex(acct, [], { k: 'list', complete: false, page: 0 });
  for (let i = 0; i < ok.length; i += 200) {
    await rawTx(await rawDb(acct), ['matches', 'index'], 'readwrite', (tx) => {
      for (const m of ok.slice(i, i + 200)) { tx.objectStore('matches').put(m); tx.objectStore('index').put(rawEntry(m)); }
    });
  }
  return ok.length;
}

/**
 * Odchudza odpowiedź /stats: zostają ustawienia, gracze (id, userId, cpuPPR), legStats/matchStats,
 * gry z turami TYLKO moimi (rzuty: segment, coords zaokrąglone, entry). Kształt jak w API,
 * więc extract() modułów działa na tym tak samo jak na pełnej odpowiedzi.
 */
function slimStats(s, idx) {
  const me = (s.players || [])[idx];
  const meId = me && me.id;
  const r3 = (v) => Math.round(v * 1000) / 1000;
  return {
    id: s.id, variant: s.variant, createdAt: s.createdAt, finishedAt: s.finishedAt,
    settings: s.settings, host: s.host ? { id: s.host.id } : null, meIdx: idx,
    players: (s.players || []).map((p) => ({ id: p.id, userId: p.userId || null, cpuPPR: p.cpuPPR == null ? null : p.cpuPPR })),
    games: (s.games || []).map((g) => ({
      id: g.id, createdAt: g.createdAt, finishedAt: g.finishedAt, winner: g.winner, winnerPlayerId: g.winnerPlayerId,
      scores: g.scores, settings: g.settings,
      turns: (g.turns || []).filter((t) => t.playerId === meId).map((t) => ({
        playerId: t.playerId, round: t.round, score: t.score, points: t.points, busted: t.busted,
        throws: (t.throws || []).map((th) => {
          const o = { segment: th.segment ? { name: th.segment.name, number: th.segment.number, multiplier: th.segment.multiplier } : null, entry: th.entry };
          if (th.coords) o.coords = { x: r3(th.coords.x), y: r3(th.coords.y) };
          return o;
        }),
      })),
    })),
    legStats: s.legStats || [],
    matchStats: s.matchStats || [],
  };
}

// ===== src/core/cache.js =====
// ---------------------------------------------------------------------------
// core/cache.js – cache danych modułów (IndexedDB konta, magazyn 'cache')
//
// W pamięci: { acct, modules: { <moduleId>: { v: dataVersion, matches: { <matchId>: { at, d } } } } }
// Do 3.0.1 cache był w localStorage['adstats-cache-v1'] (limit ok. 5 MB wspólny z Autodarts).
// Stare klucze 'adstats-cache-v1' i 'bobs27-cache-v1' są tylko czytane przy migracji, NIE są kasowane.
// ---------------------------------------------------------------------------

const CACHE_OLD_KEY = 'adstats-cache-v1';
const OLD_BOBS27_KEY = 'bobs27-cache-v1';

let cacheP = null; // { acct, p: Promise }

/** Cache konta; fresh = wczytaj ponownie z bazy (inna karta mogła go zmienić). */
function loadCache(acct, fresh) {
  if (!fresh && cacheP && cacheP.acct === acct) return cacheP.p;
  const p = rawRead(acct, 'cache', (st) => st.getAll()).then((list) => {
    const mods = {};
    for (const m of list) mods[m.id] = { v: m.v, matches: m.matches };
    return { acct, modules: mods };
  });
  cacheP = { acct, p };
  p.catch(() => { if (cacheP && cacheP.p === p) cacheP = null; });
  return p;
}

/** Zapisuje podane moduły. Zwraca false, gdy zapis się nie udał (np. brak miejsca na dysku). */
async function saveCache(c, ids) {
  try {
    await rawTx(await rawDb(c.acct), ['cache'], 'readwrite', (tx) => { for (const id of ids) tx.objectStore('cache').put({ id, v: c.modules[id].v, matches: c.modules[id].matches }); });
    return true;
  } catch (e) { console.warn('[adstats] zapis cache nieudany', e); return false; }
}

/** Moduły ze starego cache w localStorage (razem z bobs27-cache-v1 pierwszego skryptu). */
function cacheLegacy() {
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
  const c = read(CACHE_OLD_KEY);
  const mods = (c && c.schema === 1 && c.modules) || {};
  const old = read(OLD_BOBS27_KEY);
  if (old && typeof old === 'object' && !(mods.bobs27 && Object.keys(mods.bobs27.matches || {}).length)) {
    const matches = {};
    for (const id of Object.keys(old)) {
      const m = old[id];
      if (m && Array.isArray(m.legs)) matches[id] = { at: m.finishedAt, d: { legs: m.legs } };
    }
    mods.bobs27 = { v: 1, matches };
  }
  for (const id of Object.keys(mods)) if (!mods[id] || !mods[id].matches) delete mods[id];
  return mods;
}

/** Magazyn danych modułu w cache; resetuje go, gdy zmieniła się dataVersion modułu. */
function moduleStore(c, mod) {
  let s = c.modules[mod.id];
  if (!s || s.v !== mod.dataVersion) s = c.modules[mod.id] = { v: mod.dataVersion, matches: {} };
  return s;
}

/** Dane modułu jako tablica [{ id, finishedAt, data }] od najstarszego; pomija mecze z data === null. */
function moduleMatches(c, mod) {
  const s = moduleStore(c, mod);
  return Object.keys(s.matches)
    .map((id) => ({ id, finishedAt: s.matches[id].at, data: s.matches[id].d }))
    .filter((m) => m.data != null)
    .sort((a, b) => new Date(a.finishedAt) - new Date(b.finishedAt));
}

// ===== src/core/sync.js =====
// ---------------------------------------------------------------------------
// core/sync.js – rejestr modułów i synchronizacja
//
// 1. Lista: JEDNA lista meczów dla wszystkich wariantów, od najnowszych. Raz cała (z zapisem postępu,
//    bez limitu liczby meczów), potem tylko góra do pierwszego znanego meczu.
// 2. Szczegóły /stats: tylko warianty z modułem, od najnowszych, najwyżej SYNC_MAX_PER_RUN na raz,
//    przy większych ilościach wolniej (SYNC_BULK_GAP_MS). Niepobrane czekają w indeksie.
//    Przy otwartym panelu ui.js sam dociąga kolejne partie, z przerwą SYNC_CHAIN_PAUSE_MS
//    (najwyżej SYNC_CHAIN_MAX po sobie, bez dociągania po 429) – patrz syncChainOk.
// 3. Dane modułów: liczone LOKALNIE z magazynu surowego (extract), zero zapytań.
// ---------------------------------------------------------------------------

const modules = [];

/**
 * Rejestruje moduł. Dwa rodzaje:
 *  a) z danymi w cache (szybki render): id, name, variant (string), dataVersion, extract(stats, idx), render(matches, ctx)
 *  b) „surowy”: raw: true, variants: [..] albo null (= wszystkie), render(rawMatches, ctx) – dostaje odchudzone
 *     odpowiedzi /stats z IndexedDB (bez extract i cache)
 *     index: true = zamiast meczów dostaje małe wpisy indeksu (wszystkie znane mecze)
 *  c) bez danych: variants: [], render(_, ctx) – np. zakładka Ustawienia
 * Opcjonalnie: summary(matches, newIds) → HTML jednej linii do podsumowania po meczu (tylko a),
 *              onAction(name, el, ctx) – obsługa elementów z data-ads-action / data-ads-change.
 */
function registerModule(mod) {
  const need = mod.raw || mod.variants ? ['id', 'name', 'render'] : ['id', 'name', 'variant', 'dataVersion', 'extract', 'render'];
  for (const k of need) if (mod[k] == null) throw new Error('[adstats] moduł ' + (mod.id || '?') + ' bez pola ' + k);
  if (modules.some((m) => m.id === mod.id)) throw new Error('[adstats] zdublowane id modułu ' + mod.id);
  modules.push(mod);
}

/** Warianty modułu: tablica albo null (= wszystkie). */
function moduleVariants(mod) {
  if (mod.variant) return [mod.variant];
  return mod.variants === undefined ? [] : mod.variants;
}

/** Warianty, dla których pobieramy szczegóły (/stats). */
function fetchVariants() {
  const v = new Set();
  for (const m of modules) for (const x of moduleVariants(m) || []) v.add(x);
  return Array.from(v);
}

/** Indeks gracza „mnie” w meczu: userId z tokenu, potem host, na końcu 0. */
function myPlayerIndex(s) {
  if (typeof s.meIdx === 'number') return s.meIdx;
  const players = s.players || [];
  const me = myUserId();
  let idx = me ? players.findIndex((p) => p.userId === me) : -1;
  if (idx < 0) idx = players.findIndex((p) => p.userId && s.host && p.userId === s.host.id);
  return idx < 0 ? 0 : idx;
}

const LIST_PAGES_PER_RUN = 60;   // max stron listy w jednej synchronizacji (reszta następnym razem, bez gubienia)
const LIST_PAGES_AUTO = 3;       // po meczu (autosync) tylko kilka stron
const SYNC_MAX_PER_RUN = 150;    // max szczegółów meczów w jednej synchronizacji (reszta następnym razem)
const SYNC_AUTO_MAX = 5;         // po meczu (autosync) tylko kilka najnowszych
const SYNC_BULK_THRESHOLD = 20;  // powyżej tylu meczów do pobrania – tryb wolny
const SYNC_BULK_GAP_MS = 1000;   // odstęp między zapytaniami w trybie wolnym
const SYNC_MAX_FAILS = 3;        // po tylu próbach 400/404/410/422/złych danych mecz jest pomijany na stałe
const SYNC_BREAKER = 3;          // tyle błędów meczów z rzędu = przerwij (problem serwera, nie meczu)
const SYNC_BREAKER_GONE = 10;    // … dla 404/410 (skasowane mecze potrafią iść seriami)
const SYNC_MATCH_STATUS = [400, 403, 404, 410, 422]; // plus 5xx: błąd może dotyczyć jednego meczu
const SYNC_RETRY_MS = [3600000, 86400000, 7 * 86400000]; // kolejna próba po 1 h, 1 dniu, potem co 7 dni
// Samoczynne dociąganie historii (tylko przy otwartym panelu). Autodarts nie publikuje limitów API, więc to
// ostrożne założenia: partia 150 meczów (ok. 2,5 min po 1 zapytaniu/s) + przerwa = średnio < 1 zapytanie/s,
// czyli wolniej niż ręczne klikanie „Pobierz kolejną partię” zaraz po partii.
const SYNC_CHAIN_PAUSE_MS = 30000; // przerwa między partiami
const SYNC_CHAIN_MAX = 20;         // najwyżej tyle partii po sobie (≈ 3000 meczów, ok. 1 h); potem znów kliknięcie

let syncing = null;
let lastSync = null; // { at, newMatches, pending }

/** Uruchamia fn tylko, gdy żadna inna karta nie zmienia danych tego konta; inaczej zwraca null. */
function withLock(acct, fn) {
  const locks = typeof navigator !== 'undefined' && navigator.locks;
  if (!locks) return fn();
  return locks.request('adstats-' + acct, { ifAvailable: true }, (l) => (l ? fn() : null));
}

/**
 * Synchronizacja. Równoległe wywołania w karcie dostają ten sam Promise, druga karta { busy: true }.
 * Wynik: { newIds, pending, dead, have, total, listComplete, saveOk }.
 * opts.auto = po meczu: tylko nowe z góry listy (nie rusza zaległej historii).
 */
function syncAll(onStatus, opts) {
  if (!syncing) syncing = syncStart(onStatus, opts || {}).finally(() => { syncing = null; });
  return syncing;
}

async function syncStart(onStatus, opts) {
  const acct = await consentGate(onStatus);
  if (!acct) return { noConsent: true, newIds: [], pending: 0, saveOk: true };
  return (await withLock(acct, () => doSyncAll(acct, onStatus, opts))) || { busy: true, newIds: [], pending: 0, saveOk: true };
}

async function doSyncAll(acct, onStatus, opts) {
  const run = {
    acct, auto: !!opts.auto, newIds: [], fresh: new Set(),
    st: (t) => onStatus && onStatus(t),
    same: () => { if (accountId !== acct) throw new Error('Zmieniono konto w trakcie synchronizacji – kliknij „Odśwież”.'); },
  };
  const list = await rawGetMeta(acct, 'list');
  if (run.auto && !list) return null; // pierwsze pobranie historii tylko po otwarciu panelu
  await loadCache(acct, true);
  run.known = new Map((await rawIndex(acct)).map((m) => [m.id, m]));
  const last429 = apiStats.last429;

  let error = null;
  try {
    await syncList(run, list);
    await syncDetails(run);
  } catch (e) { error = e; }

  // dane modułów liczymy także po błędzie – z tego, co już mamy
  run.st('Liczę statystyki…');
  const saveOk = await deriveModules(acct);
  const p = syncProgress(run.known);
  const meta = await rawGetMeta(acct, 'list');
  lastSync = { at: new Date().toISOString(), newMatches: run.newIds.length, pending: p.pending };
  if (error) throw error;
  return Object.assign(p, { newIds: run.newIds, saveOk, listComplete: !!(meta && meta.complete), throttled: apiStats.last429 !== last429 });
}

/**
 * Czy po tej partii wolno samemu dociągnąć kolejną (n = liczba partii pobranych już po sobie).
 * Nie, gdy: nic nie zostało, serwer odpowiedział 429 (wtedy decyduje użytkownik), brak miejsca, inna karta, limit partii.
 */
function syncChainOk(r, n) {
  return !!r && !r.busy && !r.noConsent && r.saveOk !== false && !r.throttled &&
    (r.pending > 0 || r.listComplete === false) && n < SYNC_CHAIN_MAX;
}

/** Szacowany czas pobrania `pending` meczów (ms): odstępy między zapytaniami + przerwy między partiami. */
function syncEtaMs(pending) {
  if (!(pending > 0)) return 0;
  const gap = pending > SYNC_BULK_THRESHOLD ? SYNC_BULK_GAP_MS : API_MIN_GAP_MS;
  return Math.round(pending * gap * 1.1) + (Math.ceil(pending / SYNC_MAX_PER_RUN) - 1) * SYNC_CHAIN_PAUSE_MS;
}

/** „zostało ok. 12 min” / „zostało mniej niż minuta” / '' */
function syncEtaText(pending) {
  const ms = syncEtaMs(pending);
  if (!ms) return '';
  const min = Math.round(ms / 60000);
  return min < 1 ? 'zostało mniej niż minuta' : 'zostało ok. ' + min + ' min';
}

/** Ile meczów mamy / ile czeka / ile jest (na razie) niedostępnych. */
function syncProgress(known) {
  const wanted = fetchVariants();
  let have = 0, pending = 0, dead = 0;
  for (const m of known.values()) {
    if (m.full) have++;
    else if (wanted.indexOf(m.variant) >= 0) { if (m.dead || m.retryAt > Date.now()) dead++; else pending++; }
  }
  return { have, pending, dead, total: have + pending + dead };
}

/** Strona listy → { items (tylko zakończone), last }. Złe dane = błąd, żeby nie uznać listy za kompletną. */
async function syncPage(run, page, prev) {
  const j = await apiGet('/as/v0/matches/filter?size=50&page=' + page + '&sort=-finished_at', run.st, page > 1 ? SYNC_BULK_GAP_MS : 0);
  run.same();
  if (!j || !(Array.isArray(j.items) || j.items === null)) throw new Error('Nieoczekiwana odpowiedź listy meczów');
  const raw = j.items || [];
  const first = raw.length ? raw[0].id : null;
  if (first && first === prev) throw new Error('Lista meczów powtarza strony – przerywam');
  return { first, items: raw.filter((m) => m && m.id && m.finishedAt), last: !!j.last || !raw.length };
}

/**
 * Lista meczów (od najnowszych). Dwa etapy:
 *  - góra: od strony 0 do pierwszego znanego meczu; zapis wszystkich naraz, więc przerwanie nie robi luki
 *  - cała historia (raz): strona po stronie, postęp w meta 'list'. Wznowienie cofa się o stronę
 *    (skasowany mecz przesuwa listę).
 */
async function syncList(run, list) {
  const entry = (m) => ({ id: m.id, variant: m.variant, finishedAt: m.finishedAt, full: false });
  let pages = 0;

  if (list && (list.complete || list.page > 0)) {
    const fresh = new Map();
    let prev = null;
    for (let page = 0, done = false; !done; page++) {
      if (run.auto && page >= LIST_PAGES_AUTO) return;
      if (++pages > LIST_PAGES_PER_RUN) {
        // bardzo długa przerwa: następnym razem przejdź całą listę z zapisem postępu
        await rawPutIndex(run.acct, [], { k: 'list', complete: false, page: 0 });
        return;
      }
      run.st('Sprawdzam listę meczów… (strona ' + (page + 1) + ')');
      const j = await syncPage(run, page, prev);
      prev = j.first;
      for (const m of j.items) { if (run.known.has(m.id)) { done = true; break; } fresh.set(m.id, entry(m)); }
      if (j.last) done = true;
    }
    const es = Array.from(fresh.values());
    if (es.length) await rawPutIndex(run.acct, es);
    for (const e of es) { run.known.set(e.id, e); run.fresh.add(e.id); }
  }
  if ((list && list.complete) || run.auto) return;

  let prev = null, resumed = !!(list && list.page > 1);
  for (let page = Math.max(0, ((list && list.page) || 0) - 1); pages < LIST_PAGES_PER_RUN; pages++, page++) {
    run.st('Czytam listę meczów… (strona ' + (page + 1) + ', tylko za pierwszym razem)');
    const j = await syncPage(run, page, prev);
    prev = j.first;
    // po wznowieniu strona musi zachodzić na znane mecze; jeśli nie, coś ubyło z listy → od początku
    if (resumed && !j.items.some((m) => run.known.has(m.id))) { resumed = false; prev = null; page = -1; continue; }
    resumed = false;
    const es = j.items.filter((m) => !run.known.has(m.id)).map(entry);
    await rawPutIndex(run.acct, es, { k: 'list', complete: j.last, page: page + 1 });
    for (const e of es) run.known.set(e.id, e);
    if (j.last) return;
  }
}

/** Szczegóły: od NAJNOWSZEGO, najwyżej SYNC_MAX_PER_RUN. Błąd jednego meczu odkłada tylko ten mecz. */
async function syncDetails(run) {
  const { acct, known, st } = run;
  const wanted = fetchVariants();
  const todo = Array.from(known.values())
    .filter((m) => !m.full && !m.dead && !(m.retryAt > Date.now()) && wanted.indexOf(m.variant) >= 0 && (!run.auto || run.fresh.has(m.id)))
    .sort((a, b) => new Date(b.finishedAt) - new Date(a.finishedAt));
  const batch = todo.slice(0, run.auto ? SYNC_AUTO_MAX : SYNC_MAX_PER_RUN);
  const gap = batch.length > SYNC_BULK_THRESHOLD ? SYNC_BULK_GAP_MS : 0;
  const { have, total, pending } = syncProgress(known);
  let row = 0, done = 0;
  for (const e of batch) {
    const eta = run.auto ? '' : syncEtaText(pending - done++);
    st('Pobieram mecze… mam ' + (have + run.newIds.length) + ' z ' + total + (gap ? ' · tryb oszczędny' : '') + (eta ? ' · ' + eta : ''));
    let s = null, err = null, got = false;
    try {
      s = await apiGet('/as/v0/matches/' + e.id + '/stats', st, gap);
      got = true;
      if (!s || s.id !== e.id || !Array.isArray(s.players) || !Array.isArray(s.games)) throw new Error('niepełne dane meczu');
      s = slimStats(s, myPlayerIndex(s));
      s.variant = e.variant; // tak jak na liście, żeby wpis nie zmienił modułu
      s.finishedAt = s.finishedAt || e.finishedAt;
      rawEntry(s);
    } catch (x) {
      // 401, 429, brak sieci = problem ogólny → przerwij bez odkładania meczu
      if (!got && !x.bad && !x.timeout && !(x.status >= 500) && SYNC_MATCH_STATUS.indexOf(x.status) < 0) throw x;
      err = x;
    }
    run.same();
    if (err) {
      const fails = (e.fails || 0) + 1;
      const hard = got || !!err.bad || (err.status < 500 && err.status !== 403); // 403/5xx/timeout nigdy nie są „na stałe”
      const n = Object.assign({}, e, { fails, retryAt: Date.now() + SYNC_RETRY_MS[Math.min(fails, 3) - 1], dead: hard && fails >= SYNC_MAX_FAILS });
      await rawPutIndex(acct, [n]);
      known.set(n.id, n);
      console.warn('[adstats] mecz odłożony:', err.message);
      row++;
      const limit = err.status === 404 || err.status === 410 ? SYNC_BREAKER_GONE : SYNC_BREAKER;
      if (row >= limit) throw new Error('Kilka meczów z rzędu się nie pobrało (' + err.message + ') – przerywam, spróbuj później.');
      continue;
    }
    row = 0;
    await rawPut(acct, s);
    known.set(e.id, { id: e.id, variant: e.variant, finishedAt: s.finishedAt, full: true });
    run.newIds.push(e.id);
  }
}

/** Uzupełnia cache modułów (rodzaj a) z magazynu surowego, czytając tylko brakujące mecze. Bez API. */
async function deriveModules(acct) {
  const cache = await loadCache(acct);
  const idx = (await rawIndex(acct)).filter((m) => m.full);
  const changed = new Set();
  const need = new Map(); // id → moduły
  for (const mod of modules.filter((m) => m.extract)) {
    const before = cache.modules[mod.id];
    const store = moduleStore(cache, mod);
    if (store !== before) changed.add(mod.id);
    for (const m of idx) if (m.variant === mod.variant && !store.matches[m.id]) { if (!need.has(m.id)) need.set(m.id, []); need.get(m.id).push(mod); }
  }
  await rawEach(acct, Array.from(need.keys()), (s) => {
    for (const mod of need.get(s.id)) {
      let d = null;
      try { d = mod.extract(s, myPlayerIndex(s)); } catch (e) { console.warn('[adstats] ' + mod.id + '.extract', e); }
      moduleStore(cache, mod).matches[s.id] = { at: s.finishedAt, d: d == null ? null : d };
      changed.add(mod.id);
    }
  });
  return changed.size ? saveCache(cache, Array.from(changed)) : true;
}

/**
 * Przelicza cache modułów z magazynu surowego (np. po zmianie kodu modułu albo ustawień). Bez API.
 * Wpisy meczów, których nie ma w magazynie surowym (np. z migracji starego Bob's 27), zostają.
 * Zwraca null, gdy dane zmienia właśnie synchronizacja (także w innej karcie).
 */
async function rederiveModules() {
  if (syncing) return null;
  const acct = await currentAccount();
  return withLock(acct, async () => {
    const cache = await loadCache(acct, true);
    const full = new Set((await rawIndex(acct)).filter((m) => m.full).map((m) => m.id));
    for (const mod of modules.filter((m) => m.extract)) {
      const store = moduleStore(cache, mod);
      for (const id of Object.keys(store.matches)) if (full.has(id)) delete store.matches[id];
    }
    return deriveModules(acct);
  });
}

// ===== src/core/chart.js =====
// ---------------------------------------------------------------------------
// core/chart.js – prosty wykres liniowy SVG (bez bibliotek)
// ---------------------------------------------------------------------------

/**
 * points: [{ v: liczba, at: ISO data }] w kolejności chronologicznej
 * opts:
 *   refs      – linie odniesienia [{ v, color }] (przerywane, zawsze w zakresie osi), np. 0 i 27
 *   roll      – okno średniej kroczącej (domyślnie 5; 0 = bez)
 *   best      – 'max' | 'min' | null – który punkt wyróżnić jako rekord
 *   labels    – { value, roll, best } – podpisy legendy
 *   fmtValue  – formatowanie wartości w podpowiedzi
 */
function lineChart(points, opts) {
  opts = opts || {};
  const refs = opts.refs || [];
  const rollN = opts.roll == null ? 5 : opts.roll;
  const labels = Object.assign({ value: 'wynik', roll: 'średnia z ' + rollN, best: 'rekord' }, opts.labels || {});
  const fmtV = opts.fmtValue || ((v) => v);
  const scores = points.map((p) => p.v);
  if (scores.length < 2) return '';
  const W = opts.width || 292, H = opts.height || 150, L = 36, R = 6, T = 8, B = 18;
  const refVals = refs.map((r) => r.v);
  const lo = Math.min(...scores, ...refVals), hi = Math.max(...scores, ...refVals);
  const pad = (hi - lo) * 0.06 || 10;
  const min = lo - pad, max = hi + pad;
  const x = (i) => L + (i * (W - L - R)) / (scores.length - 1);
  const y = (v) => T + ((max - v) * (H - T - B)) / (max - min);
  const f = (n) => n.toFixed(1);
  const roll = rollN ? scores.map((_, i) => { const s = scores.slice(Math.max(0, i - rollN + 1), i + 1); return s.reduce((a, b) => a + b, 0) / s.length; }) : null;
  const bestIdx = opts.best === 'max' ? scores.indexOf(Math.max(...scores)) : opts.best === 'min' ? scores.indexOf(Math.min(...scores)) : -1;
  // podziałka osi Y: min, linie odniesienia, max (bez nakładania się etykiet)
  const ticks = [];
  [lo, ...refVals, hi].sort((a, b) => b - a).forEach((v) => { if (ticks.every((t) => Math.abs(y(t) - y(v)) > 11)) ticks.push(v); });
  let s = '<svg width="' + W + '" height="' + H + '" style="display:block;margin:8px 0;font:10px system-ui">';
  for (const v of ticks) {
    const ref = refs.find((r) => r.v === v);
    const col = ref ? ref.color : COLORS.grid;
    s += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + f(y(v)) + '" y2="' + f(y(v)) + '" stroke="' + col + '"' + (ref ? ' stroke-dasharray="3 3"' : '') + '/>';
    s += '<text x="' + (L - 4) + '" y="' + f(y(v) + 3) + '" text-anchor="end" fill="' + COLORS.muted + '">' + Math.round(v) + '</text>';
  }
  s += '<polyline points="' + scores.map((v, i) => f(x(i)) + ',' + f(y(v))).join(' ') + '" fill="none" stroke="' + COLORS.blue + '" stroke-width="1.5" opacity=".7"/>';
  if (roll) s += '<polyline points="' + roll.map((v, i) => f(x(i)) + ',' + f(y(v))).join(' ') + '" fill="none" stroke="' + COLORS.amber + '" stroke-width="2.5"/>';
  scores.forEach((v, i) => {
    const best = i === bestIdx;
    s += '<circle cx="' + f(x(i)) + '" cy="' + f(y(v)) + '" r="' + (best ? 4.5 : 3) + '" fill="' + (best ? COLORS.good : COLORS.blue) + '" stroke="#111827" stroke-width="1">' +
      '<title>' + fmtDate(points[i].at) + ': ' + fmtV(v) + (best ? ' (' + labels.best + ')' : '') + '</title></circle>';
  });
  s += '<text x="' + L + '" y="' + (H - 4) + '" fill="' + COLORS.muted + '">' + fmtDate(points[0].at) + '</text>';
  s += '<text x="' + (W - R) + '" y="' + (H - 4) + '" text-anchor="end" fill="' + COLORS.muted + '">' + fmtDate(points[points.length - 1].at) + '</text>';
  return s + '</svg>' +
    '<div style="font-size:11px;color:' + COLORS.muted + '"><span style="color:' + COLORS.blue + '">●</span> ' + labels.value +
    (roll ? ' &nbsp; <span style="color:' + COLORS.amber + '">━</span> ' + labels.roll : '') +
    (bestIdx >= 0 ? ' &nbsp; <span style="color:' + COLORS.good + '">●</span> ' + labels.best : '') +
    ' &nbsp; najedź na punkt</div>';
}

// ===== src/core/board.js =====
// ---------------------------------------------------------------------------
// core/board.js – geometria tarczy i rysunki SVG (mapa rzutów)
//
// Współrzędne z API (throws[].coords): x w prawo, y do góry, 1.0 = zewnętrzna krawędź pola
// podwójnego (170 mm). 20 jest na górze.
// ---------------------------------------------------------------------------

const BOARD_MM = 170;
const BOARD_ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
const BOARD_R = { bullIn: 6.35 / 170, bullOut: 15.9 / 170, tIn: 99 / 170, tOut: 107 / 170, dIn: 162 / 170, dOut: 1 };
const BOARD_RT = (BOARD_R.tIn + BOARD_R.tOut) / 2;   // środek pola potrójnego
const BOARD_RD = (BOARD_R.dIn + BOARD_R.dOut) / 2;   // środek pola podwójnego

/** Kąt (stopnie, matematycznie: 0 = w prawo, przeciwnie do wskazówek) środka sektora liczby n. */
const boardAngle = (n) => 90 - BOARD_ORDER.indexOf(n) * 18;
const wrap180 = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

/** Środek pola (liczba n, mnożnik 1–3) we współrzędnych tarczy; bull: (0,0). */
function boardTargetXY(n, mult) {
  if (n === 25) return { x: 0, y: 0 };
  const r = mult === 3 ? BOARD_RT : mult === 2 ? BOARD_RD : (BOARD_R.tOut + BOARD_R.dIn) / 2;
  const a = (boardAngle(n) * Math.PI) / 180;
  return { x: r * Math.cos(a), y: r * Math.sin(a) };
}

/**
 * Przesunięcie lotki względem celu w układzie celu (mm):
 *   rad – promieniowo (+ na zewnątrz tarczy, − do środka), tan – w bok (+ zgodnie z ruchem wskazówek,
 *   czyli „w prawo”, gdy cel obrócić na górę tarczy).
 */
function boardPolarOffset(c, n, mult) {
  const r = Math.hypot(c.x, c.y);
  const th = (Math.atan2(c.y, c.x) * 180) / Math.PI;
  const rT = mult === 3 ? BOARD_RT : BOARD_RD;
  return { rad: (r - rT) * BOARD_MM, tan: ((wrap180(boardAngle(n) - th) * Math.PI) / 180) * r * BOARD_MM, r };
}

/**
 * Rysunek całej tarczy: dots = [{ x, y, color }] – kropki; heat = [{ x, y }] – mapa gęstości
 * (wszystkie lotki, kratki ~5 mm rozmyte filtrem; kolor od niebieskiego przez żółty do czerwonego).
 */
function boardSvg(dots, size, heat) {
  const S = size || 300, c = S / 2, k = S / 2 / 1.13;
  const P = (x, y) => (c + x * k).toFixed(1) + ',' + (c - y * k).toFixed(1);
  let s = '<svg class="ads-board" width="' + S + '" height="' + S + '" style="display:block;margin:8px auto;font:10px system-ui">';
  s += '<circle cx="' + c + '" cy="' + c + '" r="' + (k * 1.0) + '" fill="#0f172a" stroke="#475569"/>';
  // delikatne sektory i pierścienie jak na prawdziwej tarczy (pod lotkami)
  for (let i = 0; i < 20; i++) {
    const a0 = i * 18 - 9, a1 = a0 + 18, ring = 'fill="' + (i % 2 ? '#16a34a' : '#dc2626') + '" fill-opacity=".2"';
    if (i % 2) s += artRing(c, c, k * BOARD_R.bullOut, k * BOARD_R.dIn, a0, a1, 'fill="#1b2740"');
    s += artRing(c, c, k * BOARD_R.dIn, k, a0, a1, ring) + artRing(c, c, k * BOARD_R.tIn, k * BOARD_R.tOut, a0, a1, ring);
  }
  if (heat && heat.length) s += boardHeatLayer(heat, c, k);
  for (const r of [BOARD_R.dIn, BOARD_R.tOut, BOARD_R.tIn, BOARD_R.bullOut, BOARD_R.bullIn]) s += '<circle cx="' + c + '" cy="' + c + '" r="' + (k * r).toFixed(1) + '" fill="none" stroke="#475569" stroke-width=".8"/>';
  for (let i = 0; i < 20; i++) {
    const a = ((90 - 9 - i * 18) * Math.PI) / 180;
    s += '<line x1="' + (c + Math.cos(a) * k * BOARD_R.bullOut).toFixed(1) + '" y1="' + (c - Math.sin(a) * k * BOARD_R.bullOut).toFixed(1) + '" x2="' + (c + Math.cos(a) * k).toFixed(1) + '" y2="' + (c - Math.sin(a) * k).toFixed(1) + '" stroke="#334155" stroke-width=".8"/>';
    const am = ((90 - i * 18) * Math.PI) / 180;
    s += '<text x="' + (c + Math.cos(am) * k * 1.07).toFixed(1) + '" y="' + (c - Math.sin(am) * k * 1.07 + 3.5).toFixed(1) + '" text-anchor="middle" fill="#9ca3af">' + BOARD_ORDER[i] + '</text>';
  }
  for (const d of dots || []) {
    const [x, y] = P(d.x, d.y).split(',');
    s += '<circle cx="' + x + '" cy="' + y + '" r="2.2" fill="' + d.color + '" fill-opacity=".75"/>';
  }
  return s + '</svg>';
}

/** Warstwa gęstości: kratki 5 mm, kolor i krycie wg liczby lotek (pierwiastek – widać też rzadkie miejsca). */
function boardHeatLayer(pts, c, k) {
  const cell = 5 / BOARD_MM, grid = {};
  let max = 0;
  for (const p of pts) {
    const key = Math.floor(p.x / cell) + ',' + Math.floor(p.y / cell);
    const v = (grid[key] = (grid[key] || 0) + 1);
    if (v > max) max = v;
  }
  const ramp = (t) => { // 0 → niebieski, 0.5 → żółty, 1 → czerwony
    const a = t < 0.5 ? [59, 130, 246] : [250, 204, 21], b = t < 0.5 ? [250, 204, 21] : [239, 68, 68], u = t < 0.5 ? t * 2 : (t - 0.5) * 2;
    return 'rgb(' + a.map((x, i) => Math.round(x + (b[i] - x) * u)).join(',') + ')';
  };
  const w = (cell * k).toFixed(2);
  let s = '<defs><filter id="ads-heat-blur" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="' + (cell * k * 0.9).toFixed(2) + '"/></filter></defs><g filter="url(#ads-heat-blur)">';
  for (const key of Object.keys(grid)) {
    const [i, j] = key.split(',').map(Number), t = Math.sqrt(grid[key] / max);
    s += '<rect x="' + (c + i * cell * k).toFixed(1) + '" y="' + (c - (j + 1) * cell * k).toFixed(1) + '" width="' + w + '" height="' + w + '" fill="' + ramp(t) + '" fill-opacity="' + (0.25 + 0.7 * t).toFixed(2) + '"/>';
  }
  return s + '</g>';
}

/**
 * Rysunek „w układzie celu” dla pól podwójnych: wszystkie próby nałożone na jeden double obrócony na górę.
 * dots = [{ tan, rad, color }] w mm. Widać, czy pudłujesz do środka, poza tarczę, czy w bok.
 */
function doubleFrameSvg(dots) {
  const W = 300, H = 210, X0 = -45, X1 = 45, Y0 = -55, Y1 = 25; // mm
  const px = (t) => ((t - X0) / (X1 - X0)) * W, py = (r) => H - ((r - Y0) / (Y1 - Y0)) * H;
  const bandIn = (BOARD_R.dIn - BOARD_RD) * BOARD_MM, bandOut = (BOARD_R.dOut - BOARD_RD) * BOARD_MM;
  const halfW = ((9 * Math.PI) / 180) * BOARD_RD * BOARD_MM;
  let s = '<svg width="' + W + '" height="' + H + '" style="display:block;margin:8px auto;font:10px system-ui;background:#0f172a;border-radius:6px">';
  s += '<rect x="0" y="0" width="' + W + '" height="' + py(bandOut).toFixed(1) + '" fill="#1e293b"/>'; // poza tarczą
  s += '<rect x="' + px(-halfW).toFixed(1) + '" y="' + py(bandOut).toFixed(1) + '" width="' + (px(halfW) - px(-halfW)).toFixed(1) + '" height="' + (py(bandIn) - py(bandOut)).toFixed(1) + '" fill="#14532d" stroke="#22c55e"/>';
  s += '<line x1="' + px(-halfW).toFixed(1) + '" x2="' + px(-halfW).toFixed(1) + '" y1="' + py(bandOut).toFixed(1) + '" y2="' + H + '" stroke="#334155" stroke-dasharray="3 3"/>';
  s += '<line x1="' + px(halfW).toFixed(1) + '" x2="' + px(halfW).toFixed(1) + '" y1="' + py(bandOut).toFixed(1) + '" y2="' + H + '" stroke="#334155" stroke-dasharray="3 3"/>';
  s += '<text x="4" y="12" fill="#9ca3af">poza tarczą</text><text x="4" y="' + (H - 6) + '" fill="#9ca3af">pole pojedyncze</text>';
  s += '<text x="' + (W - 4) + '" y="' + (H - 6) + '" text-anchor="end" fill="#9ca3af">1 kratka = 10 mm</text>';
  for (let t = -40; t <= 40; t += 10) s += '<line x1="' + px(t).toFixed(1) + '" x2="' + px(t).toFixed(1) + '" y1="' + (H - 3) + '" y2="' + H + '" stroke="#475569"/>';
  for (const d of dots) {
    const x = Math.max(2, Math.min(W - 2, px(d.tan))), y = Math.max(2, Math.min(H - 2, py(d.rad)));
    s += '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="2.4" fill="' + d.color + '" fill-opacity=".75"/>';
  }
  return s + '</svg>';
}

/** Kolor skuteczności 0–1 względem średniej avg: czerwony (słabo) → żółty → zielony (dobrze). */
function boardRateColor(r, avg) {
  const t = Math.max(0, Math.min(1, avg ? 0.5 + (r - avg) / (2 * Math.max(avg, 0.05)) : r));
  const a = t < 0.5 ? [239, 68, 68] : [250, 204, 21], b = t < 0.5 ? [250, 204, 21] : [34, 197, 94], u = t < 0.5 ? t * 2 : (t - 0.5) * 2;
  return 'rgb(' + a.map((x, i) => Math.round(x + (b[i] - x) * u)).join(',') + ')';
}

/**
 * Tarcza „skuteczność na doublach”: pierścień double pokolorowany wg trafień każdego pola (względem średniej),
 * liczba % przy polu, bull w środku. stats = { <n 1–20 | 25>: { h, a } }; pola bez prób – szare.
 */
function boardDoublesSvg(stats, size) {
  const S = size || 300, c = S / 2, k = S / 2 / 1.2;
  const pt = (rr, deg) => { const t = ((deg - 90) * Math.PI) / 180; return (c + rr * k * Math.cos(t)).toFixed(1) + ' ' + (c + rr * k * Math.sin(t)).toFixed(1); };
  const arc = (r0, r1, a0, a1, fill, tip) => '<path d="M' + pt(r1, a0) + 'A' + (r1 * k).toFixed(1) + ' ' + (r1 * k).toFixed(1) + ' 0 0 1 ' + pt(r1, a1) + 'L' + pt(r0, a1) + 'A' + (r0 * k).toFixed(1) + ' ' + (r0 * k).toFixed(1) + ' 0 0 0 ' + pt(r0, a0) + 'Z" fill="' + fill + '" stroke="#0b1220" stroke-width="1">' + (tip ? '<title>' + tip + '</title>' : '') + '</path>';
  let tot = 0, hit = 0;
  for (const n of Object.keys(stats)) { tot += stats[n].a; hit += stats[n].h; }
  const avg = tot ? hit / tot : 0;
  let s = '<svg class="ads-board" width="' + S + '" height="' + S + '" style="display:block;margin:8px auto;font:600 10px system-ui">';
  s += '<circle cx="' + c + '" cy="' + c + '" r="' + (k * 1.02).toFixed(1) + '" fill="#0b1220"/>';
  for (let i = 0; i < 20; i++) {
    const n = BOARD_ORDER[i], a0 = i * 18 - 9, a1 = a0 + 18, st = stats[n];
    s += arc(0.12, 0.78, a0, a1, i % 2 ? '#1e293b' : '#172033');
    const r = st && st.a ? st.h / st.a : null;
    s += arc(0.8, 1, a0, a1, r == null ? '#334155' : boardRateColor(r, avg), 'D' + n + (st ? ': trafione ' + st.h + ' z ' + st.a + ' lotek' + (r != null ? ' (' + Math.round(r * 100) + '%)' : '') : ': brak prób'));
    const lab = pt(1.11, i * 18).split(' ');
    s += '<text x="' + lab[0] + '" y="' + (+lab[1] + 3.5).toFixed(1) + '" text-anchor="middle" fill="#94a3b8">' + n + '</text>';
    if (r != null) { const p = pt(0.68, i * 18).split(' '); s += '<text x="' + p[0] + '" y="' + (+p[1] + 3.5).toFixed(1) + '" text-anchor="middle" fill="#e5e7eb" font-size="9">' + Math.round(r * 100) + '<tspan font-size="7" fill="#94a3b8">%</tspan></text>'; }
  }
  const b = stats[25], rb = b && b.a ? b.h / b.a : null;
  s += '<circle cx="' + c + '" cy="' + c + '" r="' + (k * 0.11).toFixed(1) + '" fill="' + (rb == null ? '#334155' : boardRateColor(rb, avg)) + '" stroke="#0b1220"><title>Bull' + (b ? ': trafione ' + b.h + ' z ' + b.a + ' lotek' : ': brak prób') + '</title></circle>';
  return s + '</svg>';
}

// ===== src/core/art.js =====
// ---------------------------------------------------------------------------
// core/art.js – małe ilustracje SVG: tarcza, lotka i obrazek w tle głównej karty każdej zakładki
//
// Wszystko rysowane w kodzie (bez plików i zewnętrznych adresów). Kolor główny = currentColor, czyli kolor
// grupy z UI_GROUPS (--ac). Ozdoby mają aria-hidden i klasę ads-i, więc uiPolish ich nie skaluje.
// ---------------------------------------------------------------------------

const artPt = (cx, cy, r, deg) => { const t = ((deg - 90) * Math.PI) / 180; return (cx + r * Math.cos(t)).toFixed(2) + ' ' + (cy + r * Math.sin(t)).toFixed(2); };
/** Wycinek pierścienia r0–r1 od kąta a0 do a1 (stopnie, 0 = góra, zgodnie ze wskazówkami). */
const artRing = (cx, cy, r0, r1, a0, a1, attrs) => '<path d="M' + artPt(cx, cy, r1, a0) + 'A' + r1.toFixed(2) + ' ' + r1.toFixed(2) + ' 0 0 1 ' + artPt(cx, cy, r1, a1) + 'L' + artPt(cx, cy, r0, a1) + 'A' + r0.toFixed(2) + ' ' + r0.toFixed(2) + ' 0 0 0 ' + artPt(cx, cy, r0, a0) + 'Z" ' + attrs + '/>';

/** Mała tarcza w prawdziwych kolorach: 20 sektorów na przemian, pierścienie double/treble czerwono-zielone, bull. */
function artBoard(cx, cy, r) {
  let g = '<circle cx="' + cx + '" cy="' + cy + '" r="' + (r + 3) + '" fill="#0b1220" stroke="#334766" stroke-width="1.5"/>';
  for (let i = 0; i < 20; i++) {
    const a0 = i * 18 - 9, a1 = a0 + 18, even = i % 2 === 0, col = 'fill="' + (even ? '#dc2626' : '#16a34a') + '"';
    g += artRing(cx, cy, r * 0.1, r, a0, a1, 'fill="' + (even ? '#1f2937' : '#d6cfb8') + '"');
    g += artRing(cx, cy, r * 0.9, r, a0, a1, col) + artRing(cx, cy, r * 0.55, r * 0.63, a0, a1, col);
  }
  return g + '<circle cx="' + cx + '" cy="' + cy + '" r="' + r * 0.1 + '" fill="#16a34a"/><circle cx="' + cx + '" cy="' + cy + '" r="' + r * 0.045 + '" fill="#dc2626"/>';
}

/** Lotka: grot w (x, y), korpus pod kątem ang (stopnie, 0 = w prawo, ujemne = w górę); fl = kolor piórek. */
const artDart = (x, y, ang, sc, fl) => '<g transform="translate(' + x + ' ' + y + ') rotate(' + ang + ') scale(' + (sc || 0.9) + ')"><path d="M0 0 9 0" stroke="#e2e8f0" stroke-width="1.6" stroke-linecap="round"/>' +
  '<rect x="8" y="-2.4" width="12" height="4.8" rx="2" fill="#94a3b8"/><path d="M11 -2.4v4.8M14 -2.4v4.8M17 -2.4v4.8" stroke="#64748b" stroke-width=".8"/><path d="M20 -1 27 -1 27 1 20 1Z" fill="#cbd5e1"/><path d="M25 0 35 -7 32 0 35 7Z" fill="' + (fl || '#3b82f6') + '"/></g>';

/** Tarcza w jednym kolorze (tło ozdobne). hits = pola do podświetlenia: ['t20', 'd16', 'b']. */
function artTarget(cx, cy, r, hits) {
  const on = (k) => (hits || []).indexOf(k) >= 0;
  const f = (o) => 'fill="currentColor" fill-opacity="' + o + '"';
  let g = '<circle cx="' + cx + '" cy="' + cy + '" r="' + (r * 1.13).toFixed(1) + '" ' + f(0.05) + '/><circle cx="' + cx + '" cy="' + cy + '" r="' + (r * 1.13).toFixed(1) + '" stroke="currentColor" stroke-opacity=".25"/>';
  for (let i = 0; i < 20; i++) {
    const n = BOARD_ORDER[i], a0 = i * 18 - 9, a1 = a0 + 18, even = i % 2 === 0;
    if (even) g += artRing(cx, cy, r * 0.1, r * 0.92, a0, a1, f(0.09));
    g += artRing(cx, cy, r * 0.92, r, a0, a1, f(on('d' + n) ? 1 : even ? 0.38 : 0.17));
    g += artRing(cx, cy, r * 0.56, r * 0.64, a0, a1, f(on('t' + n) ? 1 : even ? 0.38 : 0.17));
  }
  return g + '<circle cx="' + cx + '" cy="' + cy + '" r="' + r * 0.1 + '" ' + f(0.25) + '/><circle cx="' + cx + '" cy="' + cy + '" r="' + r * 0.045 + '" ' + f(on('b') ? 1 : 0.6) + '/>';
}

const artSpark = (x, y, s) => '<path transform="translate(' + x + ' ' + y + ') scale(' + s + ')" d="M0-6 1.6-1.6 6 0 1.6 1.6 0 6-1.6 1.6-6 0-1.6-1.6Z" fill="currentColor"/>';

/** Obrazek zakładki (kadr 200×130, treść przy prawej krawędzi). Klucz = id modułu; brak = tarcza. */
const ART = {
  // trzy lotki w T20
  x01sessions: () => artTarget(140, 84, 74, ['t20']) + artDart(136, 40, -28, 1.25, 'currentColor') + artDart(141, 42, -14, 1.25, 'currentColor') + artDart(145, 39, -44, 1.25, 'currentColor'),
  // lotka w podwójnej szesnastce
  x01checkout: () => artTarget(172, 52, 78, ['d16']) + artDart(110.5, 96.5, -24, 1.45, 'currentColor'),
  // lotka w locie i jej tor
  x01profile: () => artTarget(196, 62, 58, ['t11']) + '<path d="M18 112C52 62 92 42 146 52" stroke="currentColor" stroke-opacity=".45" stroke-width="2" stroke-dasharray="2 7" stroke-linecap="round"/>' +
    '<path d="M62 50h22M52 62h20M72 38h16" stroke="currentColor" stroke-opacity=".3" stroke-width="2" stroke-linecap="round"/>' + artDart(148, 53, 187, 1.5, 'currentColor'),
  // robot przed tarczą
  x01bots: () => artTarget(148, 66, 62, []) + '<g transform="translate(148 74)"><path d="M0-34v-10" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><circle cx="0" cy="-47" r="4.5" fill="currentColor"/>' +
    '<rect x="-31" y="-34" width="62" height="48" rx="13" fill="#0f1a30" stroke="currentColor" stroke-width="3"/><circle cx="-12" cy="-13" r="6" fill="currentColor"/><circle cx="12" cy="-13" r="6" fill="currentColor"/>' +
    '<path d="M-10 3h20" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><path d="M-37-18v14M37-18v14" stroke="currentColor" stroke-width="4" stroke-linecap="round"/><path d="M-22 48c0-18 10-26 22-26s22 8 22 26Z" fill="#0f1a30" stroke="currentColor" stroke-width="3"/></g>',
  // punkt startu: 27
  bobs27: () => artTarget(144, 66, 62, ['d1', 'd2', 'd3', 'd4', 'd5']) + '<circle cx="144" cy="66" r="29" fill="#0f1a30" stroke="currentColor" stroke-width="2.5"/><text x="144" y="77" text-anchor="middle" fill="currentColor" font-size="31" font-weight="800" font-family="system-ui">27</text>',
  bobs27doubles: () => artTarget(144, 74, 72, ['d20', 'd18', 'd4', 'd6', 'd10', 'd8', 'd9', 'd12']) + artDart(167, 6.5, 24, 1.2, 'currentColor'),
  // flaga na mecie i droga zamknięcia
  randomcheckout: () => artTarget(178, 96, 62, ['d20']) + '<path d="M20 112c26 2 28-26 54-26s26-28 56-34" stroke="currentColor" stroke-opacity=".5" stroke-width="2.5" stroke-dasharray="1 8" stroke-linecap="round"/>' +
    '<circle cx="20" cy="112" r="5" fill="currentColor" fill-opacity=".45"/><circle cx="74" cy="86" r="5" fill="currentColor" fill-opacity=".7"/>' +
    '<path d="M132 58V8" stroke="#cbd5e1" stroke-width="3" stroke-linecap="round"/><path d="M133 10h38l-9 12 9 12h-38Z" fill="currentColor"/>',
  // puchar z gałązkami
  records: () => '<circle cx="142" cy="62" r="56" fill="currentColor" fill-opacity=".08"/><g stroke="currentColor" stroke-opacity=".4" stroke-width="2.5" stroke-linecap="round"><path d="M104 28c-16 24-14 56 10 76M180 28c16 24 14 56-10 76"/>' +
    [0, 1, 2, 3].map((i) => '<path d="M' + (98 - i % 3) + ' ' + (44 + i * 16) + 'l-10-7M' + (186 + i % 3) + ' ' + (44 + i * 16) + 'l10-7"/>').join('') + '</g>' +
    '<path d="M120 24h44v22a22 22 0 0 1-44 0Z" fill="currentColor"/><path d="M120 30h-13a13 13 0 0 0 16 20M164 30h13a13 13 0 0 1-16 20" stroke="currentColor" stroke-width="5"/><path d="M137 66h10v16h-10Z" fill="currentColor" fill-opacity=".75"/>' +
    '<rect x="123" y="82" width="38" height="11" rx="3" fill="currentColor" fill-opacity=".6"/><path d="M142 31l4 8 9 1.3-6.5 6.3 1.5 8.9-8-4.200-8 4.200 1.5-8.9-6.5-6.3 9-1.3Z" fill="#0f1a30" fill-opacity=".55"/>' + artSpark(100, 14, 1) + artSpark(188, 16, 1.3) + artSpark(178, 108, 0.8),
  // celownik i grupa lotek
  heatmap: () => '<g stroke="currentColor" stroke-width="2"><circle cx="146" cy="56" r="44" stroke-opacity=".25"/><circle cx="146" cy="56" r="27" stroke-opacity=".45"/><path d="M146 2v24M146 86v24M92 56h24M176 56h24" stroke-opacity=".6" stroke-linecap="round"/></g>' +
    [[146, 55, 4], [139, 50, 3.2], [152, 61, 3.2], [150, 48, 3], [137, 61, 2.8], [158, 53, 2.6], [143, 69, 2.4], [128, 53, 2.2], [160, 70, 2.2], [149, 36, 2]].map(([x, y, r], i) => '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="currentColor" fill-opacity="' + (1 - i * 0.07).toFixed(2) + '"/>').join(''),
  // płomień serii na kartce kalendarza
  activity: () => '<g transform="translate(92 14)"><rect x="0" y="8" width="96" height="92" rx="12" fill="currentColor" fill-opacity=".09" stroke="currentColor" stroke-opacity=".35" stroke-width="2"/><path d="M0 32h96" stroke="currentColor" stroke-opacity=".35" stroke-width="2"/><path d="M24 0v16M72 0v16" stroke="currentColor" stroke-opacity=".6" stroke-width="4" stroke-linecap="round"/>' +
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((i) => '<rect x="' + (10 + (i % 5) * 16) + '" y="' + (42 + Math.floor(i / 5) * 17) + '" width="12" height="12" rx="3" fill="currentColor" fill-opacity="' + [0.12, 0.3, 0.12, 0.5, 0.3, 0.12, 0.5, 0.3, 0.7, 0.12, 0.5, 0.7, 0.85, 0.85, 1][i] + '"/>').join('') + '</g>',
};

/** Ilustracja modułu jako SVG w tle karty (cls: „ads-deco” w karcie, „ads-empty-art” przy braku danych). */
const artFor = (id, cls) => '<svg class="ads-i ' + cls + '" viewBox="0 0 200 130" fill="none" aria-hidden="true">' + (ART[id] || ART.x01sessions)() + '</svg>';

// ===== src/core/widgets.js =====
// ---------------------------------------------------------------------------
// core/widgets.js – małe kawałki HTML wspólne dla modułów
// ---------------------------------------------------------------------------

const fx = (v, n) => (v == null ? '–' : v.toFixed(n == null ? 1 : n));
const pct = (v) => (v == null ? '–' : v.toFixed(1) + '%');

/** Kolorowa strzałka różnicy (wyżej = lepiej, chyba że lowerBetter). */
function uiDelta(d, digits, lowerBetter) {
  if (d == null || isNaN(d)) return '';
  const good = lowerBetter ? d < 0 : d > 0;
  const col = Math.abs(d) < 1e-9 ? '#9ca3af' : good ? '#22c55e' : '#f87171';
  return '<b style="color:' + col + '">' + (d > 0 ? '▲ +' : d < 0 ? '▼ ' : '= ') + d.toFixed(digits == null ? 1 : digits) + '</b>';
}

const uiBox = (inner) => '<div style="margin:10px 0;padding-top:8px;border-top:1px solid #333">' + inner + '</div>';
const uiBig = (v, label, color) => '<div style="font-size:26px;font-weight:700;color:' + (color || '#22c55e') + '">' + v + '</div><div style="color:#9ca3af;font-size:12px">' + label + '</div>';

/** Cienki pasek 0–100% pod liczbą w komórce tabeli (kolor: color albo: < 30% czerwony, ≥ 60% zielony). */
const uiMeter = (r, color) => (r == null || isNaN(r) ? '' : '<span class="ads-meter"><i style="width:' + Math.max(0, Math.min(100, r * 100)).toFixed(1) + '%;background:' + (color ? color : r >= 0.6 ? '#22c55e' : r < 0.3 ? '#f87171' : '#3b82f6') + '"></i></span>');

/** Okrągły znaczek z ikoną przy wierszu listy; kind: good / warn / info / bad. */
const uiBadge = (ic, kind) => '<span class="ads-badge ' + kind + '">' + icon(ic, 14) + '</span>';

/**
 * Pasek rozkładu (części sumują się do n): parts = [{ label, v, color }]. Po najechaniu: % i liczba.
 * uiLegend – legenda do niego; z n pokazuje też % każdej części.
 */
const uiStack = (parts, n) => '<span class="ads-stack">' + parts.map((p) => (p.v ? '<i style="width:' + ((p.v / n) * 100).toFixed(1) + '%;background:' + p.color + '" title="' + esc(p.label) + ': ' + pct((p.v / n) * 100) + ' (' + p.v + ')"></i>' : '')).join('') + '</span>';
const uiLegend = (parts, n) => '<div class="ads-legend">' + parts.map((p) => '<span><i style="background:' + p.color + '"></i>' + esc(p.label) + (n ? ' <b>' + pct((p.v / n) * 100) + '</b>' : '') + '</span>').join('') + '</div>';

/**
 * Karta z tytułem i ikoną (głównie układ pełnego ekranu). span: '' | 'ads-span2' (2 kolumny) | 'ads-span' (cała szerokość);
 * w okienku span nie ma znaczenia. Dopisek 'ads-later' = w okienku karta domyślnie zwinięta (szczegóły na później). Ikona z ICONS (theme.js).
 */
const uiCard = (title, ic, inner, span) => '<div' + (span ? ' class="' + span + '"' : '') + ' style="margin:10px 0;padding-top:8px;border-top:1px solid #333">' +
  (title ? '<div class="ads-cardt">' + icon(ic, 18) + esc(title) + '</div>' : '') + inner + '</div>';

// ===== src/core/theme.js =====
// ---------------------------------------------------------------------------
// core/theme.js – wygląd panelu: ikony SVG, CSS i „polerowanie” HTML modułów
//
// Moduły zwracają prosty HTML; uiPolish() zamienia go w karty, kafelki i skalowane wykresy.
// Dzięki temu render() modułów (też Bob's 27 z testem 1:1) nie musi znać wyglądu.
// ---------------------------------------------------------------------------

const ICONS = {
  logo: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
  x01: '<circle cx="11" cy="13" r="8"/><circle cx="11" cy="13" r="3.5"/><path d="M11 13 20 4M17 4h3v3"/>',
  bobs: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="6.2"/><path d="M12 3v2.8M12 18.2V21M3 12h2.8M18.2 12H21"/>',
  rc: '<path d="M5 21V4M5 4h12l-2.5 4L17 12H5"/>',
  map: '<circle cx="12" cy="12" r="9"/><circle cx="9" cy="9" r="1" fill="currentColor"/><circle cx="14" cy="8" r="1" fill="currentColor"/><circle cx="12" cy="12" r="1" fill="currentColor"/><circle cx="15" cy="14" r="1" fill="currentColor"/><circle cx="9" cy="15" r="1" fill="currentColor"/>',
  act: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4M8 14h2M14 14h2M8 17h2"/>',
  rec: '<path d="M7 4h10v5a5 5 0 0 1-10 0V4ZM7 5.5H3.5V7A3.5 3.5 0 0 0 7 10.5M17 5.5h3.5V7a3.5 3.5 0 0 1-3.5 3.5M12 14v3.5M8 20.5c0-2 1.6-3 4-3s4 1 4 3Z"/>',
  other: '<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2 6.3M20 5v6h-6"/>',
  gear: '<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h7M15 17h5"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="13" cy="17" r="2"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  data: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  calc: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8.5 7h7M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16h.01M12 16h.01M15.5 16h.01"/>',
  down: '<path d="M12 4v11M7 11l5 5 5-5M4 20h16"/>',
  up: '<path d="M12 16V5M7 9l5-5 5 5M4 20h16"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.5h.01"/>',
  chev: '<path d="M6 9l6 6 6-6"/>',
  coach: '<path d="M4 9.5 12 5l8 4.5-8 4.5-8-4.5Z"/><path d="M7.5 11.5v4c1.2 1.3 2.7 2 4.5 2s3.3-.7 4.5-2v-4M20 9.5V15"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/>',
  expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  shrink: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
  bulb: '<path d="M12 3a6 6 0 0 0-3.5 10.9V17h7v-3.1A6 6 0 0 0 12 3ZM9.5 20.5h5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  warn: '<path d="M12 4.5 21 20H3L12 4.5ZM12 10.5v4M12 17.2h.01"/>',
  play: '<path d="M8 5.5v13l10-6.5-10-6.5Z"/>',
  next: '<path d="M5 12h13M13 7l5 5-5 5"/>',
  bot: '<rect x="4.5" y="8" width="15" height="11" rx="3"/><path d="M12 8V4M9 13h.01M15 13h.01M9.5 16h5M2.5 12v3M21.5 12v3"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c.8-4 3.8-6 7.5-6s6.7 2 7.5 6"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
};

/** Ikona SVG (kolor = kolor tekstu). */
const icon = (k, size) => '<svg class="ads-i ads-k-' + k + '" width="' + (size || 18) + '" height="' + (size || 18) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[k] || ICONS.other) + '</svg>';

/**
 * Grupy głównej nawigacji; moduł wskazuje swoją przez `group` (brak = „Inne”).
 * color = kolor zakładki (--ac: ikony, główna liczba, ilustracja), sec = podpis części menu na pełnym ekranie.
 * Zielony i czerwony są zarezerwowane dla „lepiej / gorzej”.
 */
const UI_GROUPS = [
  { id: 'coach', name: 'Trener', color: '#a78bfa' },
  { id: 'x01', name: 'X01', color: '#60a5fa', sec: 'Gra' },
  { id: 'bobs', name: "Bob's 27", color: '#22d3ee', sec: 'Gra' },
  { id: 'rc', name: 'Checkout', color: '#fb923c', sec: 'Gra' },
  { id: 'rec', name: 'Rekordy', color: '#fbbf24', sec: 'Przegląd' },
  { id: 'map', name: 'Mapa', color: '#f472b6', sec: 'Przegląd' },
  { id: 'act', name: 'Aktywność', color: '#2dd4bf', sec: 'Przegląd' },
  { id: 'other', name: 'Inne', color: '#94a3b8' },
];

const UI_CSS = `
#adstats-btn{position:fixed;right:16px;bottom:16px;z-index:99999;display:flex;align-items:center;gap:8px;padding:9px 14px;border-radius:999px;border:1px solid #3b82f6;background:#0b1530;color:#fff;font:600 13px system-ui;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.4)}
#adstats-btn:hover{background:#13224a}
#adstats-btn .ads-i{color:#60a5fa}
#adstats-panel{--ac:#60a5fa;display:flex;position:fixed;right:16px;bottom:64px;z-index:99999;box-sizing:border-box;width:min(440px,calc(100vw - 24px));height:min(720px,calc(100vh - 88px));flex-direction:column;overflow:hidden;border-radius:16px;border:1px solid #273449;background:#0f1626;color:#e5e7eb;font:13px/1.5 system-ui;box-shadow:0 12px 40px rgba(0,0,0,.6);text-align:left}
#adstats-panel *{box-sizing:border-box}
#adstats-panel button{font-family:inherit;line-height:1.3;cursor:pointer}
#adstats-panel :focus-visible,#adstats-btn:focus-visible{outline:2px solid #60a5fa;outline-offset:1px}
#adstats-panel .ads-i{flex:none;display:block}
.ads-head{display:flex;align-items:center;gap:6px;padding:10px 10px 8px 16px;background:#131d33}
.ads-title{display:flex;align-items:center;gap:8px;flex:1;font-size:15px;font-weight:700;white-space:nowrap}
.ads-title .ads-i{color:var(--ac);transition:color .2s}
.ads-hb{display:flex;align-items:center;gap:6px;padding:6px 9px;border-radius:8px;border:1px solid transparent;background:none;color:#cbd5e1;font-size:12px}
.ads-hb:hover{background:#1e2b47;color:#fff}
.ads-hb.on{background:#1d3a6e;color:#fff}
.ads-hb:disabled{opacity:.6;cursor:default}
.ads-hb.spin .ads-i{animation:ads-spin 1s linear infinite}
@keyframes ads-spin{to{transform:rotate(360deg)}}
#adstats-panel:not(.ads-full) .ads-hb .t{display:none}
#adstats-tabs{position:relative;background:#131d33;border-bottom:1px solid #273449;padding:0 8px}
.ads-groups{display:flex;gap:2px}
.ads-gsec,.ads-mark{display:none!important}
.ads-group{--gc:#94a3b8;position:relative;flex:1 1 auto;min-width:0;display:flex;flex-direction:column;align-items:center;gap:3px;padding:7px 2px 9px;border:0;border-radius:9px 9px 0 0;background:none;color:#94a3b8;font-size:11px;font-weight:600;white-space:nowrap}
.ads-group .ads-i{color:var(--gc);opacity:.75;transition:opacity .15s}
.ads-group:hover{color:#fff}
.ads-group:hover .ads-i,.ads-group.on .ads-i{opacity:1}
.ads-group.on{color:#fff;background:linear-gradient(to top,color-mix(in srgb,var(--gc) 20%,transparent),transparent)}
.ads-group.on::after{content:"";position:absolute;left:6px;right:6px;bottom:0;height:3px;border-radius:3px 3px 0 0;background:var(--gc)}
.ads-subs{display:flex;gap:4px;margin:0 -8px;padding:7px 10px;border-top:1px solid #273449;background:#101a2e}
.ads-sub{flex:1 1 auto;padding:5px 8px;border:0;border-radius:999px;background:none;color:#94a3b8;font-size:12px;white-space:nowrap}
.ads-sub:hover{color:#fff}
.ads-sub.on{background:color-mix(in srgb,var(--ac) 20%,transparent);color:#fff;font-weight:600}
#adstats-status{padding:9px 16px;font-size:12px;background:#1a2338;border-bottom:1px solid #273449}
.ads-strow{display:flex;align-items:center;gap:10px}
.ads-strow span{flex:1}
.ads-bar{height:4px;margin-top:7px;border-radius:2px;background:#0b1220;overflow:hidden}
.ads-bar i{display:block;height:100%;background:#3b82f6}
#adstats-body{flex:1;min-height:0;overflow:auto;scrollbar-gutter:stable;overscroll-behavior:contain;color-scheme:dark;scrollbar-width:thin;scrollbar-color:#334766 transparent;padding:12px 14px 16px;background:radial-gradient(520px 260px at 100% 0,color-mix(in srgb,var(--ac) 9%,transparent),transparent)}
#adstats-body.busy{opacity:.5}
#adstats-panel .ads-card{margin:0 0 10px;padding:13px 14px;border:1px solid #222e45;border-radius:12px;background:#141d30}
#adstats-panel .ads-card:last-child{margin-bottom:0}
.ads-cardh{margin-bottom:6px;color:#94a3b8;font-size:12px;font-weight:600}
.ads-cardt{display:flex;align-items:center;gap:8px;margin-bottom:8px;font-size:14px;font-weight:600}
.ads-cardt .ads-i{color:var(--ac)}
/* główna karta zakładki: kolor grupy, duża liczba i ilustracja w tle */
#adstats-panel .ads-herocard{position:relative;isolation:isolate;overflow:hidden;border-color:color-mix(in srgb,var(--ac) 32%,#222e45);background:linear-gradient(160deg,color-mix(in srgb,var(--ac) 17%,#141d30),#141d30 62%)}
#adstats-panel .ads-deco{position:absolute;z-index:-1;top:0;right:0;width:160px;height:104px;color:var(--ac);opacity:.62;pointer-events:none;-webkit-mask-image:linear-gradient(100deg,transparent 12%,#000 62%),linear-gradient(#000 58%,transparent 96%);mask-image:linear-gradient(100deg,transparent 12%,#000 62%),linear-gradient(#000 58%,transparent 96%);-webkit-mask-composite:source-in;mask-composite:intersect}
#adstats-body .ads-big{color:var(--ac);font-size:36px!important;font-weight:800!important;line-height:1.15;letter-spacing:-.02em}
#adstats-body .ads-big+div{max-width:62%;min-height:34px;margin-bottom:16px;color:#cbd5e1!important;line-height:1.4;text-wrap:balance}
.ads-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(92px,1fr));gap:12px 10px;margin:14px 0 10px}
.ads-tile{padding:0 0 0 10px;border-left:2px solid #2b3b58}
.ads-herocard .ads-tile{border-left-color:color-mix(in srgb,var(--ac) 45%,transparent)}
.ads-tile .l{color:#94a3b8;font-size:11px;line-height:1.3}
.ads-tile .v{font-size:18px;font-weight:700}
.ads-tile .e{color:#94a3b8;font-size:11px;line-height:1.35}
.ads-empty{padding:36px 20px;text-align:center;color:#94a3b8}
#adstats-panel .ads-empty-art{width:200px;height:130px;margin:0 auto 14px;color:var(--ac);opacity:.7}
#adstats-body svg.ads-fit{display:block;width:100%;height:auto;max-width:400px;margin:10px auto 6px!important}
#adstats-panel .ads-opts{display:flex!important;flex-wrap:wrap;gap:2px!important;width:fit-content;max-width:100%;margin:0 0 8px!important;padding:3px;border-radius:9px;background:#0b1220;border:1px solid #222e45}
#adstats-panel .ads-tab{padding:5px 10px;border:0;border-radius:7px;background:none;color:#94a3b8;font-size:12px}
#adstats-panel .ads-tab:hover{color:#fff}
#adstats-panel .ads-tab.on{background:color-mix(in srgb,var(--ac) 26%,transparent);color:#fff;font-weight:600}
#adstats-panel .ads-btn{display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border:1px solid #334766;border-radius:8px;background:#1e2b47;color:#fff;font-size:12px;font-weight:600;white-space:nowrap;cursor:pointer}
#adstats-panel .ads-btn:hover:not(:disabled){background:#28395c}
#adstats-panel .ads-btn.primary{border-color:#3b82f6;background:#2563eb}
#adstats-panel .ads-btn.primary:hover:not(:disabled){background:#3b74f0}
#adstats-panel .ads-btn:disabled{opacity:.4;cursor:default}
#adstats-panel .ads-btn.danger{border-color:#7f2d34;background:#3a171c;color:#fecaca}
#adstats-panel .ads-btn.danger:hover:not(:disabled){background:#541f26}
#adstats-panel .ads-btn:focus-within{outline:2px solid #60a5fa}
#adstats-panel .ads-file{position:absolute;width:1px;height:1px;opacity:0;overflow:hidden}
#adstats-panel .ads-acts{display:flex;flex-wrap:wrap;gap:8px}
.ads-row{display:flex;align-items:center;gap:12px;padding:9px 0;border-top:1px solid #222e45}
.ads-row:first-of-type{border-top:0}
.ads-row>div{flex:1;min-width:0}
.ads-row small,.ads-note{display:block;color:#94a3b8;font-size:11px;line-height:1.4}
#adstats-panel input[type=number]{width:72px;padding:6px 8px;border:1px solid #334766;border-radius:8px;background:#0b1220;color:#fff;font:13px system-ui}
#adstats-panel input[type=checkbox]{width:16px;height:16px;margin:2px 0 0;accent-color:#3b82f6;flex:none;appearance:auto}
#adstats-panel table{width:100%;border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums}
#adstats-panel td,#adstats-panel th{padding:5px 6px;text-align:right;border:0}
#adstats-panel th{color:#94a3b8;font-weight:500;font-size:11px;border-bottom:1px solid #273449}
#adstats-panel td{border-top:1px solid #1e2a42}
#adstats-panel tr:nth-child(2) td{border-top:0}
#adstats-panel td:first-child,#adstats-panel th:first-child{text-align:left}
#adstats-panel summary{cursor:pointer;list-style-position:inside}
#adstats-panel td small,#adstats-panel th small{display:block;color:#94a3b8;font-size:10.5px;font-weight:400;line-height:1.25}
#adstats-panel td small{margin-top:1px}
#adstats-panel td.ads-wide{width:55%}
.ads-meter{display:block;height:3px;margin:3px 0 0 auto;width:52px;max-width:100%;border-radius:2px;background:#0b1220;overflow:hidden}
.ads-meter i{display:block;height:100%}
.ads-stack{display:flex;height:10px;border-radius:3px;overflow:hidden;background:#0b1220}
.ads-stack i{display:block;height:100%}
.ads-legend{display:flex;flex-wrap:wrap;gap:4px 12px;margin:6px 0;color:#94a3b8;font-size:11px}
.ads-legend span{display:flex;align-items:center;gap:5px}
.ads-legend i{display:block;width:9px;height:9px;border-radius:2px}
.ads-legend b{color:#e5e7eb;font-weight:600}
.ads-toolbar{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 10px}
#adstats-panel .ads-toolbar .ads-opts{margin:0!important}
.ads-step,.ads-note-row{display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-top:1px solid #222e45}
.ads-cardh+.ads-step,.ads-cardh+.ads-note-row,summary+.ads-step,summary+.ads-note-row{border-top:0;padding-top:2px}
.ads-step>div,.ads-note-row>div{flex:1;min-width:0}
.ads-step small,.ads-note-row small{display:block;margin-top:2px;color:#94a3b8;font-size:11.5px;line-height:1.45}
.ads-stepn{position:relative;flex:none;display:flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;background:color-mix(in srgb,var(--ac) 26%,transparent);color:#fff;font-size:12px;font-weight:700}
.ads-badge{flex:none;display:flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:8px;background:#1e2b47;color:#93c5fd}
.ads-badge.good{background:#12352a;color:#4ade80}
.ads-badge.warn{background:#3a2a12;color:#fbbf24}
.ads-eyebrow{display:flex;align-items:center;gap:6px;color:var(--ac);font-size:11px;font-weight:700;letter-spacing:.05em}
.ads-eyebrow.ads-is-tip{color:#fbbf24}
#adstats-panel .ads-card:has(>.ads-is-goal){border-color:color-mix(in srgb,var(--ac) 40%,#222e45);background:linear-gradient(135deg,color-mix(in srgb,var(--ac) 13%,#141d30),#141d30 60%)}
#adstats-panel .ads-card:has(>.ads-is-tip){border-color:#3f3823;background:linear-gradient(135deg,#2a2519,#141d30 60%)}
.ads-step small.ads-hint{display:flex;gap:5px;align-items:flex-start;color:#cbd5e1}
.ads-hint .ads-i{margin-top:2px;color:var(--ac)}
.ads-route{display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin-top:10px;color:#94a3b8;font-size:12px}
.ads-route span{margin-right:3px}
.ads-route b{padding:2px 8px;border-radius:6px;background:#0b1220;color:#e5e7eb}
.ads-route .n{margin-right:3px;background:#fbbf24;color:#1c1503}
.ads-medals{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:4px 0 12px}
.ads-medal{display:flex;flex-direction:column;align-items:center;padding:12px 6px 10px;border:1px solid #4a3d1c;border-radius:12px;background:radial-gradient(circle at 50% 0,#4a3a14,#1b2030 75%);text-align:center}
#adstats-panel .ads-medal .ads-i{color:#fbbf24}
.ads-medal b{margin:3px 0 1px;color:#fde68a;font-size:21px;font-weight:800;line-height:1.2}
.ads-medal span{font-size:11px;line-height:1.3}
.ads-medal small{margin-top:auto;padding-top:4px;color:#94a3b8;font-size:10.5px;line-height:1.35}
.ads-rank{display:inline-flex;align-items:center;justify-content:center;width:19px;height:19px;margin-right:8px;border-radius:50%;background:#1e2b47;color:#94a3b8;font-size:10.5px;font-weight:700}
.ads-rank.r1{background:#fbbf24;color:#1c1503}.ads-rank.r2{background:#cbd5e1;color:#1e293b}.ads-rank.r3{background:#c2793f;color:#1f1006}
.ads-hello{display:flex;gap:14px;align-items:center}
.ads-hello>div{flex:1;min-width:0}
.ads-hello>.ads-hello-side{flex:0 1 300px;display:flex;flex-direction:column;align-items:flex-end;gap:6px;text-align:right}
.ads-hello-side small{color:#94a3b8;font-size:11px;line-height:1.4}
#adstats-panel .ads-art{flex:none;width:64px;height:64px}
.ads-intro{display:flex;flex-direction:column;align-items:center;text-align:center;padding:4px 2px}
#adstats-panel .ads-hero{width:150px;height:112px;margin:2px auto 8px}
.ads-intro-t{font-size:17px;font-weight:700}
.ads-intro-s{max-width:320px;margin-top:4px;color:#cbd5e1}
.ads-feats{display:grid;grid-template-columns:1fr 1fr;gap:8px;width:100%;margin:14px 0;text-align:left}
.ads-feat{display:flex;gap:9px;align-items:flex-start;padding:9px 10px;border-radius:10px;background:#0b1220}
.ads-feat b{display:block;font-size:12.5px}
.ads-feat small{display:block;color:#94a3b8;font-size:11px;line-height:1.35}
.ads-feati{flex:none;display:flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:8px;background:#141d30}
#adstats-panel .ads-intro-b{justify-content:center;width:100%;max-width:260px;padding:10px 16px;font-size:13px}
.ads-intro-n{display:flex;gap:6px;align-items:flex-start;max-width:340px;margin-top:10px;color:#94a3b8;font-size:11px;line-height:1.4;text-align:left}
.ads-intro-n .ads-i{margin-top:1px}
@media (max-width:380px){.ads-feats{grid-template-columns:1fr}}
#ads-tip{position:fixed;z-index:100002;max-width:260px;padding:7px 10px;border-radius:9px;border:1px solid #334766;background:rgba(11,18,32,.97);color:#cbd5e1;font:12px/1.45 system-ui;white-space:pre-line;pointer-events:none;box-shadow:0 8px 24px rgba(0,0,0,.5);opacity:0;transform:translateY(4px) scale(.98);transition:opacity .12s,transform .12s}
#ads-tip.on{opacity:1;transform:none}
#ads-tip b{display:block;color:#fff;font-size:13px}
#adstats-body [data-tip]{cursor:default}
#adstats-body svg [data-tip]{transition:filter .15s,stroke-width .15s,r .15s}
#adstats-body svg path[data-tip]:hover,#adstats-body svg rect[data-tip]:hover{filter:brightness(1.35);stroke:#fff;stroke-width:1.5}
#adstats-body svg.ads-chart circle{transition:r .15s,stroke-width .15s}
#adstats-body svg.ads-chart circle.ads-hot{r:6.5;stroke:#fff;stroke-width:2}
#adstats-body svg.ads-dense circle[r="3"]:not(.ads-hot){r:1.7;stroke:none}
#adstats-body svg.ads-dense polyline:first-of-type{opacity:.5}
#adstats-body svg .ads-guide{stroke:#64748b;stroke-dasharray:3 3;pointer-events:none}
#adstats-panel tr td{transition:background .12s}
#adstats-panel tr:hover td{background:#22304d}
#adstats-panel tr[data-tip]:hover td:first-child{box-shadow:inset 3px 0 0 var(--ac)}
#adstats-body div[data-tip]:hover>span:not(:first-child),.ads-stack i:hover{filter:brightness(1.3)}
.ads-stack i{transition:filter .12s}
#adstats-panel .ads-matches tr td{border-top:0}
#adstats-panel .ads-matches .ads-mday td{padding-top:12px;border-top:1px solid #273449;color:#cbd5e1}
#adstats-panel .ads-matches tr:nth-child(2) td{padding-top:7px;border-top:0}
#adstats-panel .ads-matches .ads-match td{background:#182339;border-top:2px solid #141d30}
#adstats-panel .ads-matches .ads-match td:first-child{border-radius:3px 0 0 3px}
#adstats-panel .ads-matches .ads-match td:last-child{border-radius:0 8px 8px 0}
#adstats-panel .ads-match.won td:first-child{box-shadow:inset 3px 0 0 #22c55e}
#adstats-panel .ads-match.lost td:first-child{box-shadow:inset 3px 0 0 #f87171}
#adstats-panel .ads-rival{display:inline-flex;align-items:center;gap:5px}
#adstats-panel small.ads-rival{display:flex}
#adstats-panel .ads-mbtn .ads-rival .ads-i,#adstats-panel .ads-rival .ads-i{color:#64748b;transform:none}
#adstats-panel .ads-matches .ads-match{cursor:pointer}
#adstats-panel .ads-matches .ads-match:hover td{background:#22304d}
#adstats-panel .ads-matches .ads-mlegs>td{padding:2px 0 10px 20px}
#adstats-panel .ads-mlegs table{border-radius:8px;overflow:hidden;background:#0b1220}
#adstats-panel .ads-mbtn{display:flex;align-items:center;gap:6px;padding:0;border:0;background:none;color:inherit;font-size:inherit;text-align:left}
#adstats-panel .ads-mbtn .ads-i{color:#94a3b8;transform:rotate(-90deg);transition:transform .15s}
#adstats-panel .ads-mbtn[aria-expanded=true] .ads-i{transform:none}
@media (max-width:430px){#adstats-panel .ads-matches .ads-mlegs>td{padding-left:0}}
.ads-more{margin-top:10px;text-align:center}
.ads-ctx{margin:0 0 8px 2px;color:#94a3b8;font-size:12px}
.ads-fold>summary{display:flex;align-items:center;gap:8px;margin:-2px 0;list-style:none;user-select:none}
.ads-fold>summary::-webkit-details-marker{display:none}
.ads-fold>summary .t{flex:1}
.ads-fold>summary .n{padding:1px 7px;border-radius:999px;background:#0b1220;color:#94a3b8;font-size:11px;font-weight:600}
.ads-fold>summary .ads-k-chev{color:#94a3b8;transition:transform .15s}
.ads-fold>summary.ads-cardt{color:#e5e7eb}
.ads-fold[open]>summary{margin-bottom:6px}
.ads-fold[open]>summary .ads-k-chev{transform:rotate(180deg)}
.ads-fold>summary:hover,.ads-fold>summary:hover .ads-k-chev{color:#fff}
.ads-toast{position:fixed;right:16px;bottom:64px;z-index:100000;box-sizing:border-box;width:min(340px,calc(100vw - 24px));padding:14px 16px;border-radius:14px;background:#131d33;border:1px solid #3b82f6;color:#e5e7eb;font:13px/1.5 system-ui;box-shadow:0 12px 40px rgba(0,0,0,.6)}
.ads-toast button{border:0;background:none;color:#cbd5e1;font:600 12px system-ui;cursor:pointer;padding:4px}
.ads-toast .ads-i{display:block}
@media (max-width:430px){.ads-hb .t{display:none}.ads-group{font-size:10px}}
/* --- pełny ekran: menu z boku, karty w kolumnach (1–3 zależnie od szerokości) --- */
#adstats-panel.ads-full{display:grid;top:16px;left:16px;right:16px;bottom:16px;width:auto;height:auto;max-width:1560px;margin:0 auto;z-index:100000;font-size:14px;
  grid-template-columns:200px minmax(0,1fr);grid-template-rows:auto auto minmax(0,1fr);grid-template-areas:"head head" "tabs status" "tabs body";box-shadow:0 0 0 100vmax rgba(2,6,23,.72),0 20px 60px rgba(0,0,0,.6)}
#adstats-panel.ads-full[style*="none"]{display:none}
.ads-full .ads-head{grid-area:head;padding:14px 16px 14px 20px;border-bottom:1px solid #273449}
.ads-full .ads-title{font-size:17px}
.ads-full #adstats-tabs{grid-area:tabs;display:flex;flex-direction:column;overflow:hidden auto;padding:14px 10px 0;border-bottom:0;border-right:1px solid #273449}
.ads-full #adstats-status{grid-area:status;padding:10px 24px}
.ads-full #adstats-body{grid-area:body;padding:20px 24px 28px}
.ads-full .ads-cols{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:18px;align-items:stretch;grid-auto-flow:row dense}
.ads-full .ads-cols>*{min-width:0}
.ads-full .ads-groups{flex-direction:column;gap:2px}
.ads-full .ads-gsec{display:block!important;margin:14px 12px 4px;color:#64748b;font-size:11px;font-weight:600}
.ads-full .ads-gsec[hidden]{display:none!important}
.ads-full .ads-mark{display:block!important;flex:0 1 auto;min-height:0;width:230px;margin:auto 0 -70px -62px;color:var(--ac);opacity:.3;pointer-events:none;transition:color .2s}
.ads-full .ads-group{border-radius:10px;flex:none;flex-direction:row;justify-content:flex-start;gap:12px;padding:10px 12px;font-size:13.5px}
.ads-full .ads-group .ads-i{width:20px;height:20px}
.ads-full .ads-group:hover{background:#1a2742}
.ads-full .ads-group.on{background:linear-gradient(to right,color-mix(in srgb,var(--gc) 24%,transparent),transparent)}
.ads-full .ads-group.on::after{left:0;right:auto;top:8px;bottom:8px;width:3px;height:auto;border-radius:3px}
.ads-full .ads-subs{flex-direction:column;gap:1px;margin:2px 0 8px 21px;padding:0 0 0 10px;border-top:0;border-left:1px solid #2b3b58;background:none}
.ads-full .ads-sub{flex:none;text-align:left;padding:7px 12px;border-radius:8px;font-size:13px}
#adstats-panel.ads-full .ads-card{margin:0;padding:16px 18px}
.ads-full .ads-toolbar,.ads-full .ads-ctx,.ads-full .ads-empty,.ads-full .ads-span,.ads-full #adstats-welcome{grid-column:1/-1}
.ads-full .ads-toolbar,.ads-full .ads-ctx{margin:0!important}
.ads-full .ads-span2{grid-column:span 2}
.ads-full .ads-fold:not([open]){align-self:start}
.ads-full #adstats-welcome,#adstats-panel.ads-full .ads-card:has(.ads-intro){justify-self:center;width:100%;max-width:620px}
.ads-full:has(#adstats-welcome){grid-template-columns:0 minmax(0,1fr)}
.ads-full table{font-size:13px}
.ads-full .ads-tile .v{font-size:20px}
.ads-full #adstats-body .ads-big{font-size:42px!important}
#adstats-panel.ads-full .ads-deco{width:200px;height:130px}
.ads-full .ads-tile .l{font-size:12px}
.ads-full #adstats-body svg.ads-fit{max-width:100%}
.ads-full #adstats-body svg.ads-board{max-width:520px}
.ads-full .ads-span svg.ads-fit,.ads-full .ads-span2 svg.ads-fit{max-width:100%}
.ads-full .ads-cardt{font-size:15px}
.ads-full .ads-sticky{position:sticky;top:0}
@media (max-width:1305px){.ads-full .ads-span2{grid-column:auto}} /* 2 kolumny: karta „na 2” obok poprzedniej, bez dziury */
@media (max-width:760px){
  #adstats-panel.ads-full{top:0;left:0;right:0;bottom:0;border-radius:0;grid-template-columns:minmax(0,1fr);grid-template-rows:auto auto auto minmax(0,1fr);grid-template-areas:"head" "tabs" "status" "body"}
  .ads-full #adstats-tabs{display:block;border-right:0;border-bottom:1px solid #273449;padding:0 8px;overflow:hidden}
  .ads-full .ads-gsec,.ads-full .ads-mark{display:none!important}
  .ads-full .ads-groups{flex-direction:row}
  .ads-full .ads-group{flex:1 1 auto;flex-direction:column;justify-content:center;gap:3px;padding:7px 2px 9px;font-size:11px}
  .ads-full .ads-group.on::after{left:6px;right:6px;top:auto;bottom:0;width:auto;height:3px}
  .ads-full .ads-subs{flex-direction:row;margin:0 -8px;padding:7px 10px;border-left:0;border-top:1px solid #273449;background:#101a2e}
  .ads-full .ads-sub{flex:1;text-align:center}
  .ads-full #adstats-body{padding:12px 14px 16px}
}
${UI_GROUPS.map((g) => '#adstats-panel[data-g=' + g.id + ']{--ac:' + g.color + '}.ads-group[data-group=' + g.id + ']{--gc:' + g.color + '}#adstats-panel[data-g=rec] .ads-cardt .ads-k-' + g.id + '{color:' + g.color + '}').join('\n')}
@media (prefers-reduced-motion:reduce){.ads-hb.spin .ads-i{animation:none}}
`;

/** Układa HTML modułu: sekcje → karty, linie „Etykieta: wartość” → kafelki, wykresy → na szerokość panelu. */
function uiPolish(root, id) {
  uiTipHide(); // nowa treść – stary dymek znika
  const isSection = (n) => n.nodeType === 1 && /border-top:\s*1px solid/.test(n.getAttribute('style') || '');
  const isBar = (n) => n.nodeType === 1 && n.classList.contains('ads-opts');
  const strip = (n) => { n.style.border = n.style.borderTop = ''; n.style.margin = n.style.marginTop = ''; n.style.padding = n.style.paddingTop = ''; };
  const card = () => { const c = document.createElement('section'); c.className = 'ads-card'; return c; };

  let open = null; // karta nagłówka, do której trafia wszystko aż do następnej sekcji
  let bar = null; // kolejne przełączniki obok siebie w jednym pasku (mniej wierszy filtrów)
  for (const n of Array.from(root.childNodes)) {
    if (n.nodeType === 3 && !n.textContent.trim()) { n.remove(); continue; }
    if (isBar(n)) {
      if (!bar) { bar = document.createElement('div'); bar.className = 'ads-toolbar'; root.insertBefore(bar, n); }
      bar.appendChild(n); open = null; continue;
    }
    bar = null;
    if (isSection(n)) {
      const header = /margin-top/.test(n.getAttribute('style')); // nagłówek listy; sama treść jest dalej
      const span = ['ads-span', 'ads-span2', 'ads-later'].filter((k) => n.classList.contains(k)); // pełny ekran: karta na 2 kolumny / całą szerokość
      strip(n);
      const c = card();
      for (const k of span) c.classList.add(k);
      root.insertBefore(c, n);
      if (header) { n.className = 'ads-cardh'; c.appendChild(n); open = c; } else { while (n.firstChild) c.appendChild(n.firstChild); n.remove(); open = null; }
    } else if (n.nodeType === 1 && n.classList.contains('ads-card')) open = null;
    else if (n.nodeType === 1 && (n.id || n.classList.contains('ads-empty') || n.classList.contains('ads-ctx'))) open = null;
    else {
      if (!open) { open = card(); root.insertBefore(open, n); } // luźny tekst też dostaje kartę
      open.appendChild(n);
    }
  }
  for (const c of Array.from(root.querySelectorAll('section.ads-card'))) uiFold(c);
  // wszystko w jednym kontenerze: na pełnym ekranie to on dzieli treść na kolumny (przewija się body, nie kolumny)
  const cols = document.createElement('div');
  cols.className = 'ads-cols';
  while (root.firstChild) cols.appendChild(root.firstChild);
  root.appendChild(cols);
  for (const c of root.querySelectorAll('.ads-card')) uiTiles(c);
  uiHero(root, id);
  uiTips(root);
  uiCharts(root);
  for (const s of root.querySelectorAll('svg:not(.ads-i)')) {
    const w = parseFloat(s.getAttribute('width')), h = parseFloat(s.getAttribute('height'));
    if (w && h && !s.hasAttribute('viewBox')) s.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    s.classList.add('ads-fit');
  }
}

/**
 * Karta z nagłówkiem listy („Ostatnie legi:”, „Per double…:”) → zwijana sekcja <details>.
 * W nagłówku liczba pozycji i strzałka. Listy historii („Ostatnie …”) rosną z czasem, więc są
 * domyślnie zwinięte (tak samo dodatkowe wnioski trenera); pozostałe rozwinięte. Wybór użytkownika zapamiętany (adstats-ui-v1, fold).
 */
function uiFold(c) {
  const h = c.firstElementChild;
  const later = c.classList.contains('ads-later'); // karta ze szczegółami: zwijana tylko w okienku
  if (!h || !(h.className === 'ads-cardh' || (later && h.className === 'ads-cardt' && !uiIsWide()))) return;
  const label = h.textContent.trim().replace(/:\s*$/, '');
  const rows = c.querySelectorAll('tr td:first-child').length || c.children.length - 1;
  // osobno dla okienka i pełnego ekranu (na pełnym ekranie domyślnie wszystko rozwinięte)
  const key = (typeof activeId === 'string' ? activeId : '') + '|' + label.replace(/\s*\(.*$/, '') + (uiIsWide() ? '|w' : '');
  const saved = (uiPrefs().fold || {})[key];
  const d = document.createElement('details');
  d.className = 'ads-card ads-fold' + ['ads-span', 'ads-span2'].filter((k) => c.classList.contains(k)).map((k) => ' ' + k).join('');
  d.open = saved != null ? saved : uiIsWide() || !(later || /^(Ostatni|Co jeszcze)/.test(label)); // pełny ekran: miejsca dość, wszystko rozwinięte
  const s = document.createElement('summary');
  s.className = h.className;
  const ic = h.querySelector('.ads-i');
  s.innerHTML = (ic ? ic.outerHTML : '') + '<span class="t">' + esc(label) + '</span>' + (rows > 0 ? '<span class="n">' + rows + '</span>' : '') + icon('chev', 16);
  d.appendChild(s);
  h.remove();
  while (c.firstChild) d.appendChild(c.firstChild);
  c.replaceWith(d);
  d.addEventListener('toggle', () => { const p = uiPrefs(); p.fold = Object.assign({}, p.fold, { [key]: d.open }); uiSavePrefs(p); });
}

/** Duże liczby (uiBig) dostają kolor zakładki; pierwsza karta z taką liczbą – tło i ilustrację modułu (art.js). */
function uiHero(root, id) {
  let hero = null;
  for (const n of root.querySelectorAll('div[style*="font-size:26px"]')) {
    n.classList.add('ads-big');
    if (/color:\s*#22c55e/.test(n.getAttribute('style'))) n.style.color = ''; // domyślna zieleń = kolor zakładki; inne kolory mają znaczenie
    if (!hero) hero = n.closest('.ads-card');
  }
  if (!hero && id === 'coach') hero = (root.querySelector('.ads-hello') || root).closest('.ads-card');
  if (!hero) return;
  hero.classList.add('ads-herocard');
  if (id !== 'coach') hero.insertAdjacentHTML('beforeend', artFor(id, 'ads-deco')); // trener ma własny obrazek
}

/** Wykres liniowy: wypełnienie pod linią, a przy wielu punktach mniejsze kropki. Zawsze przed skalowaniem svg. */
let uiGradN = 0;
function uiCharts(root) {
  for (const svg of root.querySelectorAll('svg.ads-chart')) {
    const line = svg.querySelector('polyline'), pts = (line.getAttribute('points') || '').trim().split(/\s+/);
    if (pts.length < 2) continue;
    if (pts.length > 40) svg.classList.add('ads-dense');
    const y = parseFloat(svg.getAttribute('height')) - 18, x = (p) => p.split(',')[0], gid = 'ads-grad-' + ++uiGradN;
    line.insertAdjacentHTML('beforebegin', '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + COLORS.blue + '" stop-opacity=".32"/><stop offset="1" stop-color="' + COLORS.blue + '" stop-opacity="0"/></linearGradient></defs>' +
      '<polygon points="' + x(pts[0]) + ',' + y + ' ' + pts.join(' ') + ' ' + x(pts[pts.length - 1]) + ',' + y + '" fill="url(#' + gid + ')"/>');
  }
}

/** W karcie: linie złożone wyłącznie z „Etykieta: <b>wartość</b> [dopisek]” (oddzielone „ · ”) → siatka kafelków. */
function uiTiles(c) {
  let grid = null;
  for (const line of Array.from(c.children)) {
    const parts = line.tagName === 'DIV' && !line.className ? uiTileParts(line) : null;
    if (!parts) { grid = null; continue; }
    if (!grid) { grid = document.createElement('div'); grid.className = 'ads-tiles'; c.insertBefore(grid, line); }
    for (const p of parts) {
      const t = document.createElement('div');
      t.className = 'ads-tile';
      const l = document.createElement('div'), v = document.createElement('div'), e = document.createElement('div');
      l.className = 'l'; v.className = 'v'; e.className = 'e';
      l.textContent = p.label;
      v.appendChild(p.value);
      for (const x of p.extra) e.appendChild(x);
      t.append(l, v);
      if (e.textContent.trim()) t.appendChild(e);
      grid.appendChild(t);
    }
    line.remove();
  }
}

function uiTileParts(line) {
  const segs = [[]];
  for (const n of line.childNodes) {
    if (n.nodeType !== 3) { segs[segs.length - 1].push(n.cloneNode(true)); continue; }
    n.textContent.split(' · ').forEach((t, i) => { if (i) segs.push([]); if (t) segs[segs.length - 1].push(document.createTextNode(t)); });
  }
  const out = [];
  for (const s of segs) {
    const m = s[0] && s[0].nodeType === 3 && /^\s*([^:]{2,40}):\s*$/.exec(s[0].textContent);
    if (!m || !s[1] || s[1].tagName !== 'B' || s[1].textContent.length > 12) return null;
    if (s.slice(2).some((n) => n.nodeType === 1 && (n.tagName === 'DIV' || (n.tagName === 'B' && !n.getAttribute('style'))))) return null; // kilka wartości = zostaje zdanie
    out.push({ label: m[1].trim().replace(/^./, (x) => x.toUpperCase()), value: s[1], extra: s.slice(2) });
  }
  return out;
}

// ---------- podpowiedzi (dymki) ----------
// Moduły zostawiają zwykłe podpowiedzi: atrybut title (wiersze, słupki) albo <title> w SVG (punkty wykresu, pola tarczy).
// uiTips zamienia je na data-tip i jeden wspólny dymek z animacją; pierwsza linia pogrubiona, \n = nowa linia.
// Wykres liniowy: dymek z najbliższym punktem (po osi X), podświetlenie punktu i pionowa linia pomocnicza.

let uiTipEl = null;
function uiTipShow(text, x, y) {
  if (!uiTipEl) { uiTipEl = document.createElement('div'); uiTipEl.id = 'ads-tip'; document.body.appendChild(uiTipEl); }
  const lines = String(text).split('\n');
  uiTipEl.innerHTML = '<b>' + esc(lines[0]) + '</b>' + esc(lines.slice(1).join('\n'));
  const r = uiTipEl.getBoundingClientRect();
  const left = Math.min(window.innerWidth - r.width - 8, Math.max(8, x - r.width / 2));
  const top = y - r.height - 12 < 8 ? y + 16 : y - r.height - 12;
  uiTipEl.style.left = left + 'px';
  uiTipEl.style.top = top + 'px';
  uiTipEl.classList.add('on');
}
function uiTipHide() { if (uiTipEl) uiTipEl.classList.remove('on'); }

function uiTips(root) {
  // <title> w SVG i atrybut title → data-tip (bez systemowego dymka przeglądarki)
  for (const t of Array.from(root.querySelectorAll('svg title'))) { t.parentNode.setAttribute('data-tip', t.textContent.replace(/: /, '\n')); t.remove(); }
  for (const el of Array.from(root.querySelectorAll('[title]'))) {
    if (el.closest('button, label, summary')) continue; // przyciski zostawiają zwykły title
    el.setAttribute('data-tip', el.getAttribute('title'));
    el.removeAttribute('title');
  }
  // wykresy liniowe: najbliższy punkt po osi X
  for (const svg of root.querySelectorAll('svg')) {
    const dots = Array.from(svg.querySelectorAll('circle[data-tip]'));
    if (!svg.querySelector('polyline') || dots.length < 2) continue;
    svg.classList.add('ads-chart');
    for (const d of dots) { const [date, ...rest] = d.getAttribute('data-tip').split('\n'); if (rest.length) d.setAttribute('data-tip', rest.join(' ') + '\n' + date); } // wartość na górze
    const guide = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    guide.setAttribute('class', 'ads-guide');
    guide.style.display = 'none';
    svg.insertBefore(guide, svg.firstChild);
    let hot = null;
    svg.addEventListener('mousemove', (e) => {
      let best = null, bd = Infinity;
      for (const d of dots) { const b = d.getBoundingClientRect(), dx = Math.abs(b.left + b.width / 2 - e.clientX); if (dx < bd) { bd = dx; best = d; } }
      if (!best) return;
      if (hot !== best) { if (hot) hot.classList.remove('ads-hot'); hot = best; hot.classList.add('ads-hot'); }
      const vb = svg.viewBox.baseVal, cx = best.getAttribute('cx');
      guide.setAttribute('x1', cx); guide.setAttribute('x2', cx); guide.setAttribute('y1', 0); guide.setAttribute('y2', vb && vb.height ? vb.height - 16 : 130);
      guide.style.display = '';
      const b = best.getBoundingClientRect();
      uiTipShow(best.getAttribute('data-tip'), b.left + b.width / 2, b.top);
    });
    svg.addEventListener('mouseleave', () => { if (hot) hot.classList.remove('ads-hot'); hot = null; guide.style.display = 'none'; uiTipHide(); });
  }
  if (root.dataset.adsTips) return; // nasłuch raz na kontener
  root.dataset.adsTips = '1';
  root.addEventListener('mouseover', (e) => {
    const el = e.target.closest && e.target.closest('[data-tip]');
    if (!el || !root.contains(el) || el.closest('svg.ads-chart')) return;
    const b = el.getBoundingClientRect();
    uiTipShow(el.getAttribute('data-tip'), b.left + b.width / 2, b.top);
  });
  root.addEventListener('mouseout', (e) => {
    const el = e.target.closest && e.target.closest('[data-tip]');
    if (el && !el.contains(e.relatedTarget) && !el.closest('svg.ads-chart')) uiTipHide();
  });
  root.addEventListener('scroll', uiTipHide, { passive: true });
}

// ===== src/core/ui.js =====
// ---------------------------------------------------------------------------
// core/ui.js – przycisk „📊 Autodarts Stats”, panel z zakładkami, opcje modułów, komunikat (toast)
//
// Synchronizacja z API: przy otwarciu panelu (najwyżej raz na UI_SYNC_MIN_GAP_MS) i przyciskiem
// „Odśwież”. Przełączanie zakładek NIE wysyła zapytań. Zaległą historię dociągamy sami partia po partii,
// ale tylko przy otwartym panelu, z przerwą i limitem z sync.js (syncChainOk); „Wstrzymaj” albo zamknięcie
// panelu przerywa dociąganie (bieżąca partia kończy się normalnie).
// ---------------------------------------------------------------------------

const UI_KEY = 'adstats-ui-v1'; // { tab, opts: { <moduleId>: {…} } } – tylko wygoda, może zniknąć
const UI_SYNC_MIN_GAP_MS = 60 * 1000;
let uiPanel, uiBody, uiStatus, uiTabs, uiRefresh, uiGear, uiFullBtn, uiWideNow = false, welcomeOn = false, statusDone = false, activeId = null, uiLastSyncAt = 0;
const uiChain = { n: 0, timer: null }; // samoczynne dociąganie: partie pobrane po sobie, odliczanie do następnej

function uiPrefs() { try { return JSON.parse(localStorage.getItem(UI_KEY)) || {}; } catch (e) { return {}; } }
function uiSavePrefs(p) { try { localStorage.setItem(UI_KEY, JSON.stringify(p)); } catch (e) { /* ignore */ } }

function ensureUI() {
  if (document.getElementById('adstats-btn')) return;
  // inne konto w tej samej karcie: nie pokazuj danych poprzedniego
  onAccountChange = () => {
    uiChainStop();
    uiLastSyncAt = 0; renderSeq++; uiBody.innerHTML = '';
    if (uiPanel.style.display === 'none') return;
    if (!hasConsent(accountId)) { showWelcome(); return; }
    hideWelcome();
    setStatus('Zmieniono konto – kliknij „Odśwież”.');
  };
  const btn = document.createElement('button');
  btn.id = 'adstats-btn';
  btn.innerHTML = icon('logo', 18) + '<span>Autodarts Stats</span>';

  uiPanel = document.createElement('div');
  uiPanel.id = 'adstats-panel';
  uiPanel.style.display = 'none';
  uiPanel.innerHTML =
    '<div class="ads-head"><div class="ads-title">' + icon('logo', 22) + 'Autodarts Stats</div>' +
    '<button class="ads-hb" id="adstats-refresh" title="Pobierz nowe mecze">' + icon('refresh', 16) + '<span class="t">Odśwież</span></button>' +
    '<button class="ads-hb" id="adstats-settings" title="Ustawienia, kopia zapasowa, dane">' + icon('gear', 16) + '<span class="t">Ustawienia</span></button>' +
    '<button class="ads-hb" id="adstats-full"></button>' +
    '<button class="ads-hb" id="adstats-close" title="Zamknij" aria-label="Zamknij">' + icon('close', 16) + '</button></div>' +
    '<div id="adstats-tabs"><div class="ads-groups"></div><div class="ads-subs"></div><svg class="ads-i ads-mark" viewBox="0 0 200 200" fill="none" aria-hidden="true">' + artTarget(100, 100, 86, ['t20']) + '</svg></div>' +
    '<div id="adstats-status" role="status" style="display:none"></div>' +
    '<div id="adstats-body"></div>';
  const css = document.createElement('style');
  css.textContent = UI_CSS;
  document.body.appendChild(css);
  document.body.appendChild(btn);
  document.body.appendChild(uiPanel);
  uiBody = uiPanel.querySelector('#adstats-body');
  uiStatus = uiPanel.querySelector('#adstats-status');
  uiTabs = uiPanel.querySelector('#adstats-tabs');
  uiRefresh = uiPanel.querySelector('#adstats-refresh');
  uiGear = uiPanel.querySelector('#adstats-settings');
  uiFullBtn = uiPanel.querySelector('#adstats-full');
  uiFullBtn.onclick = () => setFull(!uiPanel.classList.contains('ads-full'));
  setFull(!!uiPrefs().full, true);
  // pełny ekran: po zmianie szerokości okna przerysuj, jeśli zmienił się układ (wąski / szeroki)
  let rz = 0;
  window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => {
    const mod = modules.find((m) => m.id === activeId);
    if (!mod || uiPanel.style.display === 'none') return;
    drawTabs(mod);
    if (uiIsWide() !== uiWideNow) renderModule(mod);
  }, 250); });

  const groups = uiTabs.querySelector('.ads-groups');
  let sec = null;
  for (const g of UI_GROUPS) {
    const list = groupModules(g.id);
    if (!list.length) continue;
    if (g.sec && g.sec !== sec) { // podpis części menu (widać go tylko na pełnym ekranie)
      const h = document.createElement('div');
      h.className = 'ads-gsec'; h.dataset.sec = g.sec; h.textContent = g.sec;
      groups.appendChild(h);
    }
    sec = g.sec;
    const t = document.createElement('button');
    t.className = 'ads-group';
    t.dataset.group = g.id;
    t.innerHTML = icon(g.id, 22) + '<span>' + esc(g.name) + '</span>';
    t.onclick = () => { const last = (uiPrefs().last || {})[g.id]; selectTab(list.some((m) => m.id === last) ? last : list[0].id); };
    groups.appendChild(t);
  }
  uiGear.onclick = () => selectTab(activeId === 'settings' ? uiLastTab() : 'settings');
  uiPanel.querySelector('#adstats-close').onclick = () => closePanel();
  // Esc tylko, gdy fokus jest w panelu – nie przeszkadza oknom Autodarts
  // w pełnym ekranie Esc najpierw wraca do okienka
  uiPanel.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    if (uiPanel.classList.contains('ads-full')) { setFull(false); uiFullBtn.focus(); } else { closePanel(); btn.focus(); }
  });

  // przełączniki (data-ads-set) i akcje modułów (data-ads-action / data-ads-change)
  uiBody.addEventListener('click', (e) => {
    const mod = modules.find((m) => m.id === activeId);
    if (!mod) return;
    const b = e.target.closest('[data-ads-set]');
    if (b) { setModuleOpt(mod.id, b.dataset.adsSet, b.dataset.adsVal); renderModule(mod); return; }
    const a = e.target.closest('[data-ads-action]');
    if (a) runAction(mod, a.dataset.adsAction, a);
  });
  uiBody.addEventListener('change', (e) => {
    const mod = modules.find((m) => m.id === activeId);
    const a = e.target.closest('[data-ads-change]');
    if (mod && a) runAction(mod, a.dataset.adsChange, a);
  });

  btn.onclick = () => (uiPanel.style.display === 'none' ? openPanel() : closePanel());
  uiRefresh.onclick = () => runSync(true);
}

let uiOpening = null;
/** Otwiera panel; bez zgody konta tylko ekran powitalny (zero zapytań). */
function openPanel() {
  if (!uiOpening) uiOpening = doOpenPanel().finally(() => { uiOpening = null; });
  return uiOpening;
}

async function doOpenPanel() {
  ensureUI();
  uiPanel.style.display = '';
  let acct;
  try {
    if (!accountId) setStatus('Sprawdzam logowanie…');
    acct = await consentGate(setStatus);
  } catch (e) { setStatus('Błąd: ' + e.message, COLORS.bad); return; }
  if (!acct) { showWelcome(); return; }
  hideWelcome();
  setStatus('');
  selectTab(uiLastTab());
  runSync(false);
}

function closePanel() {
  uiPanel.style.display = 'none';
  // przerwane dociąganie: ponowne otwarcie panelu od razu je wznowi (bez czekania minuty)
  if (uiChain.timer) { uiChainStop(); uiLastSyncAt = 0; }
}

/**
 * Pełny ekran: ten sam HTML i logika, inny układ z CSS (menu z boku, karty w kolumnach 1–3 zależnie od szerokości).
 * Wybór zapamiętany w adstats-ui-v1 (per przeglądarka). Moduły dostają ctx.wide (szeroka treść) i mogą wtedy dołożyć szczegóły.
 */
function setFull(on, init) {
  uiPanel.classList.toggle('ads-full', on);
  uiFullBtn.innerHTML = icon(on ? 'shrink' : 'expand', 16) + '<span class="t">' + (on ? 'Okienko' : 'Pełny ekran') + '</span>';
  uiFullBtn.title = on ? 'Wróć do okienka (Esc)' : 'Pokaż na całym ekranie';
  uiFullBtn.setAttribute('aria-pressed', String(on));
  if (init) return;
  uiSavePrefs(Object.assign(uiPrefs(), { full: on }));
  const mod = modules.find((m) => m.id === activeId);
  if (mod) { drawTabs(mod); if (uiPanel.style.display !== 'none') renderModule(mod); }
}

/** Szeroka treść (pełny ekran na komputerze / tablecie poziomo): moduły pokazują dodatkowe szczegóły. */
const uiIsWide = () => !!uiPanel && uiPanel.classList.contains('ads-full') && (uiBody.clientWidth || window.innerWidth) >= 700; // od 2 kolumn

const uiGroupOf = (m) => (UI_GROUPS.some((g) => g.id === m.group) ? m.group : 'other');
const groupModules = (gid) => modules.filter((m) => m.id !== 'settings' && uiGroupOf(m) === gid);

/** Grupa ukryta w Ustawieniach → „Widoczne zakładki” (dane nadal się pobierają i liczą). */
function uiGroupHidden(gid) { const h = getSetting('hiddenGroups'); return Array.isArray(h) && h.indexOf(gid) >= 0; }
/** Grupy z modułami, które nie są ukryte (kolejność menu). */
const uiVisibleGroups = () => UI_GROUPS.filter((g) => groupModules(g.id).length && !uiGroupHidden(g.id));

/** Ostatnio oglądana zakładka statystyk (nie ustawienia), z widocznej grupy. */
function uiLastTab() {
  const saved = uiPrefs().tab;
  const ok = (id) => modules.some((m) => m.id === id && m.id !== 'settings' && !uiGroupHidden(uiGroupOf(m)));
  if (ok(saved)) return saved;
  if (ok('x01sessions')) return 'x01sessions';
  const g = uiVisibleGroups()[0];
  return g ? groupModules(g.id)[0].id : 'settings';
}

function selectTab(id) {
  const mod = modules.find((m) => m.id === id);
  const changed = activeId !== id;
  activeId = id;
  if (id !== 'settings') {
    const p = uiPrefs();
    const gid = uiGroupOf(mod);
    uiSavePrefs(Object.assign(p, { tab: id, last: Object.assign({}, p.last, { [gid]: id }) }));
  }
  drawTabs(mod);
  if (changed && statusDone) setStatus(''); // potwierdzenie akcji nie idzie za użytkownikiem na inną zakładkę
  if (changed) { uiBody.scrollTop = 0; uiBody.classList.add('busy'); if (mod.onShow) mod.onShow(); }
  return renderModule(mod);
}

/** Zaznacza grupę i rysuje jej podzakładki (gdy jest ich więcej niż jedna). */
function drawTabs(mod) {
  const isSet = mod.id === 'settings';
  const gid = isSet ? null : uiGroupOf(mod);
  for (const t of uiTabs.querySelectorAll('.ads-group')) { t.style.display = uiGroupHidden(t.dataset.group) ? 'none' : ''; t.classList.toggle('on', t.dataset.group === gid); t.setAttribute('aria-pressed', String(t.dataset.group === gid)); }
  const vis = uiVisibleGroups();
  for (const h of uiTabs.querySelectorAll('.ads-gsec')) h.hidden = !vis.some((g) => g.sec === h.dataset.sec);
  // kolor zakładki (--ac w CSS): ikony, główna liczba i ilustracja
  uiPanel.dataset.g = gid || 'settings';
  uiGear.classList.toggle('on', isSet);
  uiGear.setAttribute('aria-pressed', String(isSet));
  const subs = uiTabs.querySelector('.ads-subs');
  const list = gid ? groupModules(gid) : [];
  subs.style.display = list.length > 1 ? 'flex' : 'none';
  // pełny ekran: podzakładki pod aktywną grupą w bocznym menu; okienko: pasek pod grupami
  const active = uiTabs.querySelector('.ads-group.on');
  if (uiPanel.classList.contains('ads-full') && window.innerWidth > 760 && active) active.after(subs); else uiTabs.querySelector('.ads-groups').after(subs);
  const focused = subs.contains(document.activeElement) ? mod.id : null;
  subs.innerHTML = '';
  for (const m of list) {
    const b = document.createElement('button');
    b.className = 'ads-sub' + (m.id === mod.id ? ' on' : '');
    b.dataset.id = m.id;
    b.textContent = m.tab || m.name;
    b.setAttribute('aria-pressed', String(m.id === mod.id));
    b.onclick = () => selectTab(m.id);
    subs.appendChild(b);
    if (m.id === focused) b.focus();
  }
}

/** Akcja modułu; każdy błąd trafia do paska statusu. */
async function runAction(mod, name, el) {
  if (!mod.onAction) return;
  try { await mod.onAction(name, el, moduleCtx(mod)); } catch (e) { console.error('[adstats] ' + mod.id + '.' + name, e); setStatus('Błąd: ' + e.message, COLORS.bad); }
}

/** Pasek statusu; „… X z Y” rysuje postęp, action = { label, run } dodaje przycisk. */
function setStatus(text, color, action) {
  if (!uiStatus) return;
  statusDone = color === COLORS.good;
  uiStatus.style.display = text ? 'block' : 'none';
  if (!text) { uiStatus.innerHTML = ''; return; }
  const m = /(?:mam|Masz) (\d+) z (\d+)/.exec(text);
  uiStatus.innerHTML = '<div class="ads-strow"><span>' + esc(text) + '</span>' + (action ? '<button class="ads-btn">' + esc(action.label) + '</button>' : '') + '</div>' +
    (m && +m[2] ? '<div class="ads-bar"><i style="width:' + Math.min(100, (m[1] / m[2]) * 100).toFixed(1) + '%"></i></div>' : '');
  uiStatus.style.color = color || COLORS.warn;
  if (action) uiStatus.querySelector('button').onclick = action.run;
}

/** Opcje modułu (np. wybrana grupa ustawień) – zapamiętane w adstats-ui-v1. */
function moduleOpts(id) { const p = uiPrefs(); return (p.opts && p.opts[id]) || {}; }
function setModuleOpt(id, k, v) {
  const p = uiPrefs(); p.opts = p.opts || {}; p.opts[id] = Object.assign({}, p.opts[id], { [k]: v }); uiSavePrefs(p);
}

/**
 * ctx przekazywany do render(matches, ctx) i onAction(name, el, ctx):
 *   ctx.opt(key, domyślna) – odczyt opcji modułu
 *   ctx.buttons(key, aktualna, [{ v, label }]) – HTML przełącznika; klik zapisuje opcję i renderuje ponownie
 *   ctx.rerender() – ponowny render aktywnej zakładki
 *   ctx.setStatus(text, color)
 *   ctx.wide – pełny ekran z szeroką treścią: można dołożyć szczegóły (liczone tylko wtedy)
 */
function moduleCtx(mod) {
  const opts = moduleOpts(mod.id);
  return {
    opt: (k, d) => (opts[k] != null ? opts[k] : d),
    buttons: (k, cur, list) => '<div class="ads-opts" style="display:flex;flex-wrap:wrap;gap:4px;margin:4px 0">' + list.map((o) =>
      '<button class="ads-tab' + (String(o.v) === String(cur) ? ' on' : '') + '" data-ads-set="' + esc(k) + '" data-ads-val="' + esc(o.v) + '">' + esc(o.label) + '</button>').join('') + '</div>',
    rerender: () => renderModule(mod),
    setStatus,
    wide: uiIsWide(),
  };
}

let renderSeq = 0;
async function renderModule(mod) {
  if (!mod || activeId !== mod.id) return;
  const seq = ++renderSeq;
  try {
    let data;
    const acct = await currentAccount();
    if (seq !== renderSeq) return;
    if (!hasConsent(acct)) { showWelcome(); return; }
    if (mod.extract) data = moduleMatches(await loadCache(acct), mod);
    else if (mod.index) data = await rawIndex(acct);
    else if (mod.raw) data = await rawAll(acct, mod.variants || null);
    else data = null;
    uiWideNow = uiIsWide();
    const html = await mod.render(data, moduleCtx(mod));
    if (accountId !== acct) return;
    if (seq === renderSeq && activeId === mod.id) {
      const top = uiBody.scrollTop;
      uiBody.innerHTML = /</.test(html) ? html : '<div class="ads-empty">' + artFor(mod.id, 'ads-empty-art') + html + '</div>';
      uiPolish(uiBody, mod.id);
      uiBody.classList.remove('busy');
      uiBody.scrollTop = top;
    }
  } catch (e) {
    console.error('[adstats] ' + mod.id + '.render', e);
    if (seq === renderSeq) uiBody.classList.remove('busy');
    if (seq === renderSeq) uiBody.innerHTML = '<div style="color:#f87171">Błąd modułu: ' + esc(e.message) + '</div>';
  }
}

function uiChainStop() { if (uiChain.timer) clearInterval(uiChain.timer); uiChain.timer = null; }

/** Odliczanie do kolejnej partii; po nim runSync(true, true). „Wstrzymaj” zostawia ręczny przycisk. */
function uiChainWait(r, left) {
  uiChainStop();
  const until = Date.now() + SYNC_CHAIN_PAUSE_MS;
  const eta = syncEtaText(r.pending);
  const pause = () => { uiChainStop(); setStatus(left + ' · wstrzymane.', null, { label: 'Pobierz kolejną partię', run: () => runSync(true) }); };
  const tick = () => {
    if (welcomeOn || uiPanel.style.display === 'none') { uiChainStop(); return; }
    const s = Math.ceil((until - Date.now()) / 1000);
    if (s <= 0) { uiChainStop(); runSync(true, true); return; }
    setStatus(left + ' · następna partia za ' + s + ' s' + (eta ? ' · ' + eta : ''), null, { label: 'Wstrzymaj', run: pause });
  };
  uiChain.timer = setInterval(tick, 1000);
  tick();
}

/**
 * Synchronizacja z API i ponowny render. force=false: pomija, jeśli była < 1 min temu.
 * chained = kolejna partia samoczynnego dociągania (inaczej licznik partii startuje od zera).
 */
async function runSync(force, chained) {
  if (!force && Date.now() - uiLastSyncAt < UI_SYNC_MIN_GAP_MS) return null;
  uiChainStop();
  if (!chained) uiChain.n = 0;
  uiLastSyncAt = Date.now();
  uiRefresh.disabled = true;
  uiRefresh.classList.add('spin');
  try {
    const r = await syncAll(setStatus);
    if (r.noConsent) { uiLastSyncAt = 0; showWelcome(); return r; }
    if (welcomeOn) return r;
    // nie przerywaj wpisywania w ustawieniach
    if (!(activeId === 'settings' && uiBody.contains(document.activeElement))) renderModule(modules.find((m) => m.id === activeId));
    if (r.busy) setStatus('Dane pobiera właśnie inna karta Autodarts.');
    else if (!r.saveOk) setStatus('Uwaga: brak miejsca na dysku – część statystyk się nie zapisała.', COLORS.bad);
    else if (r.pending || r.listComplete === false) {
      const left = 'Masz ' + r.have + ' z ' + r.total + (r.listComplete ? '' : '+') + ' meczów (od najnowszych)';
      const open = uiPanel.style.display !== 'none';
      if (open && syncChainOk(r, ++uiChain.n)) uiChainWait(r, left);
      else {
        if (!open) uiLastSyncAt = 0; // panel zamknięty w trakcie partii: otwarcie od razu wznowi
        setStatus(left + '.' + (r.throttled ? ' Serwer prosił o przerwę – dokończ za jakiś czas.' : ''), null, { label: 'Pobierz kolejną partię', run: () => runSync(true) });
      }
    }
    else if (r.dead) setStatus('Pobrane wszystko oprócz niedostępnych meczów: ' + r.dead + '.');
    else setStatus('');
    return r;
  } catch (e) {
    if (welcomeOn) return null; // w trakcie zmieniono konto
    renderModule(modules.find((m) => m.id === activeId));
    setStatus('Błąd: ' + e.message, COLORS.bad, { label: 'Ponów', run: () => runSync(true) });
    return null;
  } finally {
    uiRefresh.disabled = false;
    uiRefresh.classList.remove('spin');
  }
}

/** Komunikat w rogu (podsumowanie po meczu). Znika po zamknięciu albo po czasie. */
function showToast(html, ms) {
  for (const x of document.querySelectorAll('.ads-toast')) x.remove();
  const t = document.createElement('div');
  t.className = 'ads-toast';
  t.setAttribute('role', 'status');
  t.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center"><b style="display:flex;gap:8px;align-items:center">' + icon('logo', 18) + 'Po meczu</b><button data-x="close" title="Zamknij" aria-label="Zamknij">' + icon('close', 16) + '</button></div>' +
    html + '<div style="margin-top:8px"><button data-x="open" style="padding-left:0;color:#93c5fd">Pokaż statystyki →</button></div>';
  t.querySelector('[data-x=close]').onclick = () => t.remove();
  t.querySelector('[data-x=open]').onclick = () => { t.remove(); openPanel(); };
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms || 30000);
}

// ===== src/core/welcome.js =====
// ---------------------------------------------------------------------------
// core/welcome.js – ekran powitalny i zgoda użytkownika (osobno na konto)
//
// localStorage['adstats-consent-v1'] = { <userId>: { v: WELCOME_VERSION, at } }
// Bez zgody apiGet odmawia, a synchronizacja nie startuje (także po meczu). Zmiana ważnej treści
// = podbij WELCOME_VERSION, ekran pokaże się ponownie. Tekst musi odpowiadać temu, co robi kod.
// ---------------------------------------------------------------------------

const WELCOME_VERSION = 2; // 2: samoczynne dociąganie kolejnych partii
const CONSENT_KEY = 'adstats-consent-v1';

function consentAll() {
  try { const c = JSON.parse(localStorage.getItem(CONSENT_KEY)); return c && typeof c === 'object' ? c : {}; } catch (e) { return {}; }
}
function hasConsent(acct) {
  const c = acct && consentAll()[acct];
  return !!c && c.v === WELCOME_VERSION;
}
/** Zapisuje zgodę (on = true) albo ją usuwa. Rzuca błąd, gdy się nie zapisze. */
function setConsent(acct, on) {
  const c = consentAll();
  if (on) c[acct] = { v: WELCOME_VERSION, at: new Date().toISOString() }; else delete c[acct];
  if (Object.keys(c).length) localStorage.setItem(CONSENT_KEY, JSON.stringify(c)); else localStorage.removeItem(CONSENT_KEY);
}

/**
 * Konto ze zgodą albo null. Dopóki w tej przeglądarce nikt nie wyraził zgody, nie wymusza zapytania
 * aplikacji o token (tylko czeka chwilę, aż aplikacja sama je wyśle).
 */
async function consentGate(onStatus) {
  if (!accountId) {
    if (Object.values(consentAll()).some((c) => c && c.v === WELCOME_VERSION)) await ensureToken(onStatus);
    else await waitFor(() => accountId, 3000);
  }
  return hasConsent(accountId) ? accountId : null;
}

/** Treść wspólna dla ekranu powitalnego i „O dodatku” w Ustawieniach. */
function welcomeText() {
  const h = (t) => '<div style="margin-top:10px;font-weight:600">' + t + '</div>';
  const li = (i, t) => '<div style="display:flex;gap:6px;margin-top:4px"><span>' + i + '</span><span>' + t + '</span></div>';
  return '<div>Nieoficjalny dodatek ze statystykami Twoich meczów. Nie jest powiązany z Autodarts.</div>' +
    h('Co robi') +
    '<div>Pobiera historię Twoich meczów i liczy z niej statystyki: X01, Bob\'s 27, Random Checkout, mapę rzutów i aktywność. Trener podpowiada z tych danych, co ćwiczyć (liczy na miejscu, bez dodatkowych zapytań).</div>' +
    h('Twoje dane') +
    li('✅', 'Łączy się tylko z Autodarts i tylko odczytuje. Niczego nie zmienia na Twoim koncie.') +
    li('✅', 'Autor nie dostaje Twoich danych. Bez własnego serwera, reklam i śledzenia.') +
    li('✅', 'Mecze i statystyki są zapisane w tej przeglądarce. Wyczyszczenie danych strony usuwa też statystyki.') +
    li('✅', 'Korzysta z Twojego zalogowania. Nie zna hasła, a tokenu nie zapisuje.') +
    h('Zanim zaczniesz') +
    li('⚠️', '<span><b>Używasz na własną odpowiedzialność.</b> Regulamin Autodarts zabrania automatycznego pobierania danych i nieautoryzowanych narzędzi bez pisemnej zgody. Autodarts może ograniczyć lub zablokować konto.</span>') +
    li('⏳', 'Pierwsze pobranie idzie powoli, jedno zapytanie na sekundę, partiami po ' + SYNC_MAX_PER_RUN + ' meczów (ok. 2,5 min każda), żeby nie obciążać serwera. ' +
      'Gdy panel jest otwarty, kolejne partie pobierają się same, z ' + Math.round(SYNC_CHAIN_PAUSE_MS / 1000) + '-sekundową przerwą (najwyżej ' + SYNC_CHAIN_MAX + ' po sobie). Możesz to wstrzymać.');
}

/** Pokazuje ekran powitalny w panelu zamiast zakładek. */
function showWelcome() {
  const acct = accountId;
  uiChainStop();
  renderSeq++;
  welcomeOn = true;
  uiTabs.style.display = 'none';
  uiRefresh.style.display = 'none';
  uiGear.style.display = 'none';
  uiBody.classList.remove('busy');
  setStatus('');
  uiBody.innerHTML = '<div id="adstats-welcome"><div style="font-size:16px;font-weight:600;margin-bottom:6px">👋 Witaj</div>' + welcomeText() +
    '<label style="display:flex;gap:8px;align-items:flex-start;margin:14px 0 10px;cursor:pointer"><input type="checkbox" data-ads-welcome="check"> <span>Rozumiem i chcę pobrać swoje mecze</span></label>' +
    '<div class="ads-acts"><button class="ads-btn primary" data-ads-welcome="yes" disabled>Zaczynamy</button><button class="ads-btn" data-ads-welcome="no">Nie teraz</button></div></div>';
  const el = (k) => uiBody.querySelector('[data-ads-welcome="' + k + '"]');
  const check = el('check'), yes = el('yes');
  check.onchange = () => { yes.disabled = !check.checked; };
  el('no').onclick = () => closePanel();
  uiBody.scrollTop = 0;
  yes.onclick = async () => {
    if (!check.checked) return;
    yes.disabled = true;
    try { await acceptWelcome(acct); await openPanel(); } catch (e) { setStatus('Błąd: ' + e.message, COLORS.bad); yes.disabled = !check.checked; }
  };
}

/** acct = konto, któremu pokazano ekran (null = jeszcze nieznane; wtedy po zgodzie wolno wymusić token). */
async function acceptWelcome(acct) {
  if (!accountId) await ensureToken(setStatus);
  const now = await currentAccount();
  if (acct && now !== acct) throw new Error('zmieniono konto – zamknij i otwórz panel ponownie');
  setConsent(now, true);
}

/** Kończy ekran powitalny: przywraca zakładki. */
function hideWelcome() {
  welcomeOn = false;
  uiTabs.style.display = '';
  uiRefresh.style.display = '';
  uiGear.style.display = '';
}

/**
 * Usuwa wszystkie dane bieżącego konta: bazę konta, jego mecze w starej bazie (do 3.0.1), stary cache
 * (jeśli należy do tego konta) i zgodę. Ustawienia wyglądu zostają. Zwraca false, gdy trwa synchronizacja.
 */
async function deleteMyData() {
  if (syncing) return false;
  const acct = await currentAccount();
  return !!(await withLock(acct, async () => {
    // zgoda najpierw: po błędzie w połowie nic się samo nie pobierze ponownie
    setConsent(acct, false);
    await rawDestroy(acct);
    cacheP = null;
    lastSync = null;
    return true;
  }));
}

// ===== src/core/autosync.js =====
// ---------------------------------------------------------------------------
// core/autosync.js – podsumowanie po meczu
//
// Co 3 s sprawdzamy TYLKO adres strony (bez zapytań). Gdy opuszczasz stronę meczu (/matches/…),
// po 5 s robimy jedną małą synchronizację (1 strona listy + /stats nowego meczu; bez zaległej historii)
// i pokazujemy komunikat z linijkami summary() modułów. Najwyżej raz na AUTOSYNC_MIN_GAP_MS.
// ---------------------------------------------------------------------------

const AUTOSYNC_RECENT_MS = 15 * 60 * 1000;
const AUTOSYNC_MIN_GAP_MS = 2 * 60 * 1000;
let autoLastPath = location.pathname;
let autoLastRun = 0;

function startAutoSync() {
  setInterval(() => {
    const p = location.pathname;
    if (p === autoLastPath) return;
    const left = autoLastPath;
    autoLastPath = p;
    if (/^\/matches\/[0-9a-f-]{20,}/.test(left) && getSetting('autoSync')) setTimeout(autoSyncNow, 5000);
  }, 3000);
}

async function autoSyncNow() {
  if (Date.now() - autoLastRun < AUTOSYNC_MIN_GAP_MS || !auth) return;
  autoLastRun = Date.now();
  let r;
  try { r = await syncAll(null, { auto: true }); } catch (e) { console.warn('[adstats] autosync', e); return; }
  uiLastSyncAt = Date.now(); // otwarcie panelu zaraz po meczu nie pyta API drugi raz
  if (uiPanel && uiPanel.style.display !== 'none') renderModule(modules.find((m) => m.id === activeId));
  if (!r || !r.newIds.length) return;
  // tylko mecze zakończone przed chwilą (trwające właśnie pobieranie historii zwraca też stare)
  const acct = await currentAccount();
  const recent = new Set((await rawIndex(acct)).filter((m) => Date.now() - new Date(m.finishedAt) < AUTOSYNC_RECENT_MS).map((m) => m.id));
  const ids = r.newIds.filter((id) => recent.has(id));
  if (!ids.length) return;
  const cache = await loadCache(acct);
  const lines = [];
  for (const mod of modules) {
    if (!mod.summary || !mod.extract || uiGroupHidden(uiGroupOf(mod))) continue;
    try {
      const all = moduleMatches(cache, mod);
      if (!all.some((m) => ids.indexOf(m.id) >= 0)) continue;
      const line = mod.summary(all, ids);
      if (line) lines.push('<div style="margin-top:6px"><span style="color:#9ca3af;font-size:12px">' + esc(mod.name) + '</span><br>' + line + '</div>');
    } catch (e) { console.warn('[adstats] ' + mod.id + '.summary', e); }
  }
  if (lines.length) showToast(lines.join(''));
}

// ===== src/modules/x01-common.js =====
// ---------------------------------------------------------------------------
// modules/x01-common.js – wspólne funkcje modułów X01 (sam nic nie rejestruje)
//
// /as/v0/matches/{id}/stats dla X01:
//   settings: { baseScore, inMode, outMode, bullMode, maxRounds }
//   games[]: { id, winnerPlayerId, finishedAt, turns[] }
//     UWAGA: games[].winner i games[].scores są w KOLEJNOŚCI RZUCANIA w tym legu (starter się zmienia),
//     nie w kolejności players[] – zwycięzcę bierz z winnerPlayerId.
//     turns[]: { playerId, round, score (pozostało PO turze), points (0 przy bust), busted, throws[] }
//       throws[]: { segment: { name: 'D16'|'S20'|'M5'|…, number, bed, multiplier } }
//   legStats[]: { stats: [{ gameId, playerId, dartsThrown, score (punkty w legu), first9Score,
//                 checkouts (lotki w double), checkoutsHit, less60, plus60, plus100, plus140, plus170, total180 }] }
//   Kubełki less60/plus60/plus100/plus140/plus170/total180 są rozłączne (suma = liczba tur).
// ---------------------------------------------------------------------------


/** Klucz ustawień, po którym grupujemy (np. "501 · Double-out"). */
function x01Key(st) {
  st = st || {};
  return (st.baseScore || '?') + (st.inMode && st.inMode !== 'Straight' ? ' · ' + st.inMode + '-in' : '') + ' · ' + (st.outMode || '?') + '-out';
}

function x01DartPoints(seg, bullMode) {
  if (!seg) return 0;
  if (seg.number === 25 && bullMode === '50/50') return seg.multiplier ? 50 : 0;
  return (seg.number || 0) * (seg.multiplier || 0);
}

/**
 * Moje legi z meczu X01 z pełnym zestawem danych; moduły wybierają z tego, co im potrzebne.
 * Zwraca [] dla nie-X01 / braku danych.
 */
function x01MyLegs(s, idx) {
  const me = (s.players || [])[idx];
  if (!me) return [];
  const st = s.settings || {};
  const key = x01Key(st);
  const legStats = [];
  for (const ls of s.legStats || []) for (const x of ls.stats || []) if (x.playerId === me.id) legStats.push(x);
  const out = [];
  for (const g of s.games || []) {
    if (!g.finishedAt) continue;
    const gst = Object.assign({}, st, g.settings || {});
    const turns = (g.turns || []).filter((t) => t.playerId === me.id);
    if (!turns.length) continue;
    const ls = legStats.find((x) => x.gameId === g.id) || null;

    // analiza lotka po lotce: próby na double (tylko double-out), lotki, punkty, najlepsza tura
    let rem = gst.baseScore || 501, darts = 0, pts = 0, hi = 0, f9 = 0, f9d = 0;
    const att = {}; // { 'D16': [próby, trafienia] }
    let fin = null, finPts = null;
    for (const t of turns) {
      let r = rem;
      for (const th of t.throws || []) {
        darts++;
        const seg = th.segment || {};
        if (gst.outMode === 'Double' && r > 0 && ((r <= 40 && r % 2 === 0) || r === 50)) {
          const target = r === 50 ? 'DB' : 'D' + r / 2;
          const a = att[target] || (att[target] = [0, 0]);
          a[0]++;
          if (seg.multiplier === 2 && seg.number === (r === 50 ? 25 : r / 2)) a[1]++;
        }
        r -= x01DartPoints(seg, gst.bullMode);
        if (r <= 1) break; // koniec lega albo bust
      }
      const p = t.busted ? 0 : (t.points || 0);
      pts += p;
      if (p > hi) hi = p;
      if (f9d < 9) { f9 += p; f9d += (t.throws || []).length; }
      if (t.score === 0 && !t.busted) {
        const last = (t.throws || [])[(t.throws || []).length - 1];
        fin = last && last.segment ? last.segment.name : null;
        finPts = t.points;
      }
      rem = typeof t.score === 'number' ? t.score : r;
    }
    out.push({
      at: g.finishedAt, key,
      // games[].winner i games[].scores są w kolejności rzucania w danym legu (starter się zmienia!) → winnerPlayerId
      won: g.winnerPlayerId ? g.winnerPlayerId === me.id : !!fin,
      darts: ls ? ls.dartsThrown : darts,
      pts: ls ? ls.score : pts,
      f9: ls ? ls.first9Score : f9, f9d: Math.min(9, ls ? ls.dartsThrown : f9d),
      co: ls ? ls.checkouts : Object.values(att).reduce((a, x) => a + x[0], 0),
      coHit: ls ? ls.checkoutsHit : (fin ? 1 : 0),
      t100: ls ? ls.plus100 + ls.plus140 + ls.plus170 + ls.total180 : null,
      t140: ls ? ls.plus140 + ls.plus170 + ls.total180 : null,
      t180: ls ? ls.total180 : null,
      hi, fin, finPts, att,
    });
  }
  return out;
}

/**
 * Moje lotki z meczu X01, każda z kontekstem (dla mapy rzutów):
 * { seg, coords, entry, rem (pozostało PRZED lotką), target (liczba 1–20/25 przy próbie na double, inaczej null), at }
 * Ta sama logika „pozostało” co w x01MyLegs (stan z t.score po każdej turze).
 */
function x01Darts(s, idx) {
  const me = (s.players || [])[idx];
  if (!me) return [];
  const st = s.settings || {};
  const out = [];
  for (const g of s.games || []) {
    if (!g.finishedAt) continue;
    const gst = Object.assign({}, st, g.settings || {});
    let rem = gst.baseScore || 501;
    for (const t of (g.turns || []).filter((t) => t.playerId === me.id)) {
      let r = rem;
      for (const th of t.throws || []) {
        const seg = th.segment || {};
        const isAtt = gst.outMode === 'Double' && r > 0 && ((r <= 40 && r % 2 === 0) || r === 50);
        out.push({ seg, coords: th.coords || null, entry: th.entry, rem: r, target: isAtt ? (r === 50 ? 25 : r / 2) : null, at: g.finishedAt });
        r -= x01DartPoints(seg, gst.bullMode);
        if (r <= 1) break;
      }
      rem = typeof t.score === 'number' ? t.score : r;
    }
  }
  return out;
}

/** Rywal w meczu: { opp: 'solo' | 'bot' | 'human' | 'guest' | 'multi', ppr: poziom bota albo null }. */
function x01Opponent(s, idx) {
  const others = (s.players || []).filter((p, i) => i !== idx);
  if (!others.length) return { opp: 'solo', ppr: null };
  if (others.length > 1) return { opp: 'multi', ppr: null };
  const o = others[0];
  return o.cpuPPR != null ? { opp: 'bot', ppr: o.cpuPPR } : { opp: o.userId ? 'human' : 'guest', ppr: null };
}

/** Data bez ułamków sekund (oszczędność miejsca w cache). */
const x01ShortAt = (iso) => (iso ? String(iso).replace(/\.\d+Z$/, 'Z') : iso);

/** Dane modułu X01 do cache: klucz ustawień raz na mecz, legi z wybranymi polami (bez null/false/{}). */
function x01Extract(s, idx, fields) {
  const legs = x01MyLegs(s, idx);
  if (!legs.length) return null;
  return { key: legs[0].key, legs: legs.map((l) => { const o = { at: x01ShortAt(l.at) }; for (const f of fields) { const v = l[f]; if (v == null || v === false || (typeof v === 'object' && !Object.keys(v).length)) continue; o[f] = v; } return o; }) };
}

/** Spłaszcza dane modułu (data = { key, legs: [...] }) do listy legów od najstarszego; dokleja key. */
function x01Flat(matches) {
  const legs = [];
  for (const m of matches) for (const l of (m.data.legs || [])) legs.push(Object.assign({ key: m.data.key }, l));
  return legs.sort((a, b) => new Date(a.at) - new Date(b.at));
}

/** Przełącznik grupy ustawień (najczęstsza domyślnie); zwraca { legs, html }. */
function x01PickGroup(legs, ctx) {
  const counts = {};
  for (const l of legs) counts[l.key] = (counts[l.key] || 0) + 1;
  const keys = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
  let cur = ctx.opt('g', keys[0]);
  if (!counts[cur]) cur = keys[0];
  return {
    key: cur,
    legs: legs.filter((l) => l.key === cur),
    html: keys.length > 1 ? ctx.buttons('g', cur, keys.map((k) => ({ v: k, label: k + ' (' + counts[k] + ')' }))) : '<div class="ads-ctx">' + esc(cur || '') + '</div>',
  };
}

/** Sesje: kolejne legi z przerwą ≤ ustawienie sessionGapMin (domyślnie 90 min). */
function x01Sessions(legs) {
  const out = [];
  let cur = null, prev = 0;
  for (const l of legs) {
    const t = new Date(l.at).getTime();
    if (!cur || t - prev > getSetting('sessionGapMin') * 60000) out.push(cur = { at: l.at, legs: [] });
    cur.legs.push(l);
    prev = t;
  }
  return out;
}

/** Średnia 3 lotek ważona lotkami (jak w Autodarts): punkty / lotki × 3. */
const x01Avg = (legs) => { const d = legs.reduce((a, l) => a + l.darts, 0); return d ? (legs.reduce((a, l) => a + l.pts, 0) / d) * 3 : null; };
const x01F9 = (legs) => { const d = legs.reduce((a, l) => a + l.f9d, 0); return d ? (legs.reduce((a, l) => a + l.f9, 0) / d) * 3 : null; };
const x01Co = (legs) => { const a = legs.reduce((s, l) => s + (l.co || 0), 0); return a ? (legs.reduce((s, l) => s + (l.coHit || 0), 0) / a) * 100 : null; };

// ===== src/modules/bobs27.js =====
// ---------------------------------------------------------------------------
// modules/bobs27.js – Bob's 27: rekord, średnie, trend, wykres, ostatnie legi
//
// WAŻNE: wynik końcowy lega to games[].scores[playerIndex] z /matches/{id}/stats.
// "maximumScore" z /us/v0/profile/stats/bobs27 to najwyższy stan W TRAKCIE lega – nie używać.
// ---------------------------------------------------------------------------

registerModule({
  id: 'bobs27',
  name: "Bob's 27",
  group: 'bobs', tab: 'Wyniki',
  variant: "Bob's 27",
  dataVersion: 1, // zmiana = ponowne pobranie wszystkich meczów tego modułu

  extract(s, idx) {
    return {
      legs: (s.games || []).filter((g) => g.finishedAt).map((g) => ({
        score: g.scores ? g.scores[idx] : null,
        mode: g.settings && g.settings.mode,
        order: g.settings && g.settings.order,
        at: g.finishedAt,
      })),
    };
  },

  render(matches, ctx) {
    const wide = !!(ctx && ctx.wide); // pełny ekran: inny układ, te same obliczenia
    // wszystkie legi z wynikiem liczbowym, chronologicznie; grupy po ustawieniach order · mode
    const legs = [];
    for (const m of matches) for (const l of m.data.legs) if (typeof l.score === 'number') legs.push(l);
    legs.sort((a, b) => new Date(a.at) - new Date(b.at));
    const groups = {};
    for (const l of legs) {
      const k = (l.order || '?') + ' · ' + (l.mode || '?');
      (groups[k] = groups[k] || []).push(l);
    }
    if (!legs.length) return 'Brak zakończonych legów Bob\'s 27.';

    let html = '';
    const keys = Object.keys(groups).sort((a, b) => groups[b].length - groups[a].length);
    for (const k of keys) {
      const g = groups[k];
      const scores = g.map((l) => l.score);
      const best = g.reduce((a, b) => (b.score > a.score ? b : a));
      const last10 = scores.slice(-10);
      if (wide) {
        html += uiCard(k + ' · ' + g.length + ' legów', 'bobs',
          uiBig(best.score, 'rekord (' + fmtDate(best.at) + ')') +
          '<div style="margin-top:6px">Średnia ost. 10: <b>' + avg(last10) + '</b> · ogółem: <b>' + avg(scores) + '</b> · Ostatni wynik: <b>' + scores[scores.length - 1] + '</b></div>' +
          bobsTrend(scores) +
          lineChart(g.slice(-100).map((l) => ({ v: l.score, at: l.at })), {
            refs: [{ v: 0, color: '#7f1d1d' }, { v: 27, color: '#6b7280' }], roll: 5, best: 'max', width: 640, height: 230,
            labels: { value: 'wynik lega', roll: 'średnia z 5', best: 'rekord' },
          }) + (g.length > 100 ? '<div style="color:#9ca3af;font-size:11px">wykres: ostatnie 100 legów</div>' : ''), 'ads-span2');
        continue;
      }
      html += '<div style="margin:10px 0;padding-top:8px;border-top:1px solid #333">' +
        '<div style="color:#9ca3af;font-size:12px">' + esc(k) + ' · ' + g.length + ' legów</div>' +
        '<div style="font-size:26px;font-weight:700;color:#22c55e">' + best.score + '</div>' +
        '<div style="color:#9ca3af;font-size:12px">rekord (' + fmtDate(best.at) + ')</div>' +
        '<div style="margin-top:6px">Średnia ost. 10: <b>' + avg(last10) + '</b> · ogółem: <b>' + avg(scores) + '</b></div>' +
        '<div>Ostatni wynik: <b>' + scores[scores.length - 1] + '</b></div>' +
        bobsTrend(scores) +
        lineChart(g.slice(-100).map((l) => ({ v: l.score, at: l.at })), {
          refs: [{ v: 0, color: '#7f1d1d' }, { v: 27, color: '#6b7280' }],
          roll: 5, best: 'max',
          labels: { value: 'wynik lega', roll: 'średnia z 5', best: 'rekord' },
        }) +
        (g.length > 100 ? '<div style="color:#9ca3af;font-size:11px">wykres: ostatnie 100 legów</div>' : '') + '</div>';
    }
    if (wide) {
      return html + uiCard('Ostatnie legi', 'act', '<table><tr><th>Data</th><th>Ustawienia</th><th>Wynik</th></tr>' +
        legs.slice(-20).reverse().map((l) => '<tr><td>' + fmtDate(l.at) + '</td><td style="color:#9ca3af">' + esc((l.order || '?') + ' · ' + (l.mode || '?')) + '</td><td><b style="color:' + (l.score < 0 ? '#f87171' : '#22c55e') + '">' + l.score + '</b></td></tr>').join('') + '</table>');
    }
    html += '<div style="margin-top:8px;padding-top:8px;border-top:1px solid #333;font-size:12px;color:#9ca3af">Ostatnie legi:</div>';
    html += legs.slice(-10).reverse().map((l) => '<div style="display:flex;justify-content:space-between;font-size:12px"><span>' + fmtDate(l.at) + '</span><b>' + l.score + '</b></div>').join('');
    return html;
  },

  // podsumowanie po meczu – osobna funkcja, nie zmienia obliczeń z render()
  summary(matches, newIds) {
    const all = [], fresh = [];
    for (const m of matches) for (const l of m.data.legs) if (typeof l.score === 'number') (newIds.indexOf(m.id) >= 0 ? fresh : all).push(l);
    if (!fresh.length) return null;
    // rekord i średnia w tej samej grupie ustawień (order · mode) co ostatni leg
    const grp = (l) => (l.order || '?') + ' · ' + (l.mode || '?');
    const g = grp(fresh[fresh.length - 1]);
    all.splice(0, all.length, ...all.filter((l) => grp(l) === g));
    const best = all.length ? Math.max(...all.map((l) => l.score)) : null;
    const top = Math.max(...fresh.map((l) => l.score));
    return 'Wynik: <b>' + fresh.map((l) => l.score).join(', ') + '</b>' +
      (best == null ? '' : top > best ? ' · <b style="color:#22c55e">🏆 nowy rekord (było ' + best + ')</b>' : ' · rekord ' + best) +
      (all.length >= 5 ? ' · średnia ost. 5 przed: ' + avg(all.slice(-5).map((l) => l.score)) : '');
  },
});

/** Ostatnie 5 vs poprzednie 5 (od 10 legów). */
function bobsTrend(scores) {
  if (scores.length < 10) return '';
  const a = avg(scores.slice(-5)), b = avg(scores.slice(-10, -5)), d = a - b;
  const col = d > 0 ? '#22c55e' : d < 0 ? '#f87171' : '#9ca3af';
  return '<div>Ost. 5 vs poprzednie 5: <b style="color:' + col + '">' + (d > 0 ? '▲ +' : d < 0 ? '▼ ' : '= ') + d + '</b> <span style="color:#9ca3af">(' + a + ' vs ' + b + ')</span></div>';
}

// ===== src/modules/bobs27doubles.js =====
// ---------------------------------------------------------------------------
// modules/bobs27doubles.js – Bob's 27: trafienia per double (gdzie tracę punkty)
//
// Cel rundy ustalany z rzutów i zmiany wyniku (działa dla każdej kolejności):
//   wynik wzrósł o 2·n·h → cel Dn trafiony h razy;  wynik spadł o 2·n → cel Dn, 0 trafień.
//   Bull: number 25 (2·25 = 50 za trafienie).
// Nie zmienia nic w module Bob's 27 – osobne dane w cache (ten sam wariant, mecze pobierane raz).
// ---------------------------------------------------------------------------

registerModule({
  id: 'bobs27doubles',
  name: "Bob's doubles",
  group: 'bobs', tab: 'Pola podwójne',
  variant: "Bob's 27",
  dataVersion: 1,

  extract(s, idx) {
    const me = (s.players || [])[idx];
    if (!me) return null;
    const legs = [];
    for (const g of s.games || []) {
      if (!g.finishedAt) continue;
      const r = bobsRounds(g, me.id).map((x) => [x.target, x.hits, x.throws.length || 3]);
      if (r.length) legs.push({ at: g.finishedAt, order: g.settings && g.settings.order, r });
    }
    return legs.length ? { legs } : null;
  },

  render(matches, ctx) {
    const legs = [];
    for (const m of matches) for (const l of m.data.legs) legs.push(l);
    legs.sort((a, b) => new Date(a.at) - new Date(b.at));
    if (!legs.length) return 'Brak legów Bob\'s 27 z danymi rzutów.';

    const range = ctx.opt('n', 'all');
    const sel = range === 'all' ? legs : legs.slice(-Number(range));
    const tally = (ls) => {
      const t = {};
      for (const l of ls) for (const [n, h, d] of l.r) { const x = t[n] || (t[n] = { h: 0, d: 0 }); x.h += h; x.d += d; }
      return t;
    };
    const t = tally(sel), tAll = tally(legs);
    const nums = Object.keys(t).map(Number).sort((a, b) => a - b);
    const totH = nums.reduce((a, n) => a + t[n].h, 0), totD = nums.reduce((a, n) => a + t[n].d, 0);
    const rate = (x) => (x && x.d ? (x.h / x.d) * 100 : null);
    const weakest = nums.filter((n) => t[n].d >= 6).sort((a, b) => rate(t[a]) - rate(t[b])).slice(0, 3);
    const maxR = Math.max(1, ...nums.map((n) => rate(t[n]) || 0));
    const name = (n) => (n === 25 ? 'Bull' : 'D' + n);

    let html = ctx.buttons('n', range, [{ v: 'all', label: 'wszystkie (' + legs.length + ')' }, { v: '10', label: 'ost. 10 legów' }, { v: '5', label: 'ost. 5' }]);
    html += uiBox(
      uiBig(pct(totD ? (totH / totD) * 100 : null), 'trafienia w double (' + totH + '/' + totD + ' lotek, ' + sel.length + ' legów)') +
      (weakest.length ? '<div style="margin-top:6px">Najsłabsze: ' + weakest.map((n) => '<b>' + name(n) + '</b> ' + pct(rate(t[n]))).join(' · ') + '</div>' : '') +
      (ctx.wide ? bobsDblWide(nums, t, rate, name, sel.length) : ''));
    if (ctx.wide) {
      // pełny ekran: tarcza z % trafień na każdym polu (Bob's 27)
      const st = {};
      for (const n of nums) st[n] = { h: t[n].h, a: t[n].d };
      html += uiCard('Tarcza skuteczności', 'map', '<div class="ads-sticky">' + boardDoublesSvg(st, 320) +
        '<div style="font-size:11px;color:#9ca3af;text-align:center">liczba = % trafień · kolor względem Twojej średniej · najedź na pole</div></div>');
    }
    html += '<div style="margin-top:8px;padding-top:8px;border-top:1px solid #333;font-size:12px;color:#9ca3af">% trafień per double' + (range !== 'all' ? ' (▲▼ vs wszystkie legi)' : '') + ':</div>' +
      nums.map((n) => {
        const r = rate(t[n]);
        const d = range !== 'all' && tAll[n] ? r - rate(tAll[n]) : null;
        return '<div title="' + esc(name(n) + '\nTrafienia: ' + t[n].h + ' z ' + t[n].d + ' lotek (' + pct(r) + ')' + (tAll[n] && range !== 'all' ? '\nWszystkie legi: ' + pct(rate(tAll[n])) : '') + (weakest.includes(n) ? '\nJedno z najsłabszych pól' : '')) + '" style="display:flex;align-items:center;gap:6px;font-size:12px"><span style="width:34px;color:#9ca3af">' + name(n) + '</span>' +
          '<span style="flex:1;background:#1f2937;height:10px;border-radius:3px"><span style="display:block;height:10px;border-radius:3px;background:' + (weakest.includes(n) ? '#f87171' : '#22c55e') + ';width:' + ((r || 0) / maxR) * 100 + '%"></span></span>' +
          '<b style="width:44px;text-align:right">' + pct(r) + '</b><span style="width:30px;text-align:right;color:#9ca3af">' + t[n].h + '/' + t[n].d + '</span>' +
          (d != null ? '<span style="width:52px;text-align:right">' + uiDelta(d) + '</span>' : '') + '</div>';
      }).join('');
    return html;
  },
});

/**
 * Rundy Bob's 27 z celem ustalonym z rzutów i zmiany wyniku (działa dla każdej kolejności):
 *   wynik wzrósł o 2·n·h → cel Dn trafiony h razy;  wynik spadł o 2·n → cel Dn, 0 trafień.
 * Zwraca [{ target, hits, throws }]; rundy, których nie da się ustalić, są pomijane.
 */
function bobsRounds(g, meId) {
  let prev = 27;
  const out = [];
  for (const t of (g.turns || []).filter((t) => t.playerId === meId)) {
    const delta = t.score - prev;
    prev = t.score;
    const throws = t.throws || [];
    let target = null, hits = 0;
    if (delta > 0) {
      for (const th of throws) {
        const sg = th.segment || {};
        if (sg.multiplier !== 2) continue;
        const h = throws.filter((x) => x.segment && x.segment.multiplier === 2 && x.segment.number === sg.number).length;
        if (2 * sg.number * h === delta) { target = sg.number; hits = h; break; }
      }
    } else if (delta < 0) {
      target = -delta / 2;
    }
    if (target) out.push({ target, hits, throws });
  }
  return out;
}

/** Pełny ekran: dodatkowe liczby pod podsumowaniem (najlepsze pola, kafelki). */
function bobsDblWide(nums, t, rate, name, legsN) {
  const best = nums.filter((n) => t[n].d >= 6).sort((a, b) => rate(t[b]) - rate(t[a])).slice(0, 3);
  const zero = nums.filter((n) => t[n].d >= 6 && !t[n].h);
  const h = nums.reduce((a, n) => a + t[n].h, 0), d = nums.reduce((a, n) => a + t[n].d, 0);
  return (best.length ? '<div>Najlepsze: ' + best.map((n) => '<b style="color:#22c55e">' + name(n) + '</b> ' + pct(rate(t[n]))).join(' · ') + '</div>' : '') +
    '<div>Legi: <b>' + legsN + '</b> · Trafienia: <b>' + h + '</b> · Lotki: <b>' + d + '</b></div>' +
    '<div>Na rundę: <b>' + fx((h / Math.max(1, legsN * nums.length)) * 1, 2) + '</b> trafień · Pola bez trafienia: <b>' + zero.length + '</b>' + (zero.length ? ' ' + zero.map(name).join(', ') : '') + '</div>';
}

// ===== src/modules/x01sessions.js =====
// ---------------------------------------------------------------------------
// modules/x01sessions.js – X01: średnia per sesja (sesja = legi z przerwą ≤ 90 min)
// i lista meczów pogrupowana po dniach (klik w mecz = jego legi)
// ---------------------------------------------------------------------------

const X01S_DAYS = 10;            // ile dni dokłada „Pokaż starsze” (od razu: 10 na pełnym ekranie, 5 w okienku)
let x01sMore = 0;                // dołożone dni, do przeładowania strony
const x01sOpen = new Set();      // id rozwiniętych meczów (przeżywa ponowny render po synchronizacji)

/** Odmiana po polsku: 1 mecz, 2 mecze, 5 meczów. */
const x01sPl = (n, one, few, many) => n + ' ' + (n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many);
const x01sLegs = (n) => x01sPl(n, 'leg', 'legi', 'legów');

/** Mecze (dane modułu) → dni od najnowszego: [{ at, legs, matches: [{ id, at, opp, ppr, legs }] }]. Dzień = data pierwszego lega. */
function x01sByDay(matches) {
  const days = new Map();
  const list = matches.filter((m) => (m.data.legs || []).length).map((m) => ({ id: m.id, at: m.data.legs[0].at, opp: m.data.opp, ppr: m.data.ppr, legs: m.data.legs }));
  for (const m of list.sort((a, b) => new Date(b.at) - new Date(a.at))) {
    const k = fmtDate(m.at);
    if (!days.has(k)) days.set(k, { at: m.at, legs: [], matches: [] });
    days.get(k).matches.push(m);
    days.get(k).legs.push(...m.legs);
  }
  return Array.from(days.values());
}

/** Tabela: wiersz dnia, pod nim mecze; pod każdym meczem ukryty wiersz z legami. */
function x01sMatchTable(days, wide) {
  const time = (iso) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
  const day = (iso) => new Date(iso).toLocaleDateString('pl-PL', { weekday: 'short', day: '2-digit', month: '2-digit', year: '2-digit' });
  const rival = (m) => (m.opp === 'bot' ? 'bot ' + m.ppr : m.opp === 'human' ? 'gracz' : m.opp === 'guest' ? 'gość' : m.opp === 'multi' ? '3+ graczy' : 'solo');
  const rivalIcon = (m) => icon(m.opp === 'bot' ? 'bot' : m.opp === 'solo' ? 'x01' : 'user', 13);
  const result = (m) => {
    const w = m.legs.filter((l) => l.won).length, n = m.legs.length;
    if (m.opp === 'solo') return x01sLegs(n);
    if (m.opp === 'multi') return w + ' z ' + x01sLegs(n);
    return '<b style="color:' + (w > n - w ? COLORS.good : w < n - w ? COLORS.bad : COLORS.muted) + '">' + w + ':' + (n - w) + '</b>';
  };
  // kolorowy pasek z lewej: wygrany / przegrany mecz (z jednym rywalem)
  const tone = (m) => { const w = m.legs.filter((l) => l.won).length * 2 - m.legs.length; return m.opp === 'solo' || m.opp === 'multi' || !w ? '' : w > 0 ? ' won' : ' lost'; };
  const nums = (legs) => (wide
    ? '<td><b>' + fx(x01Avg(legs)) + '</b></td><td>' + fx(x01F9(legs)) + '</td><td>' + pct(x01Co(legs)) + '</td>'
    : '<td><b>' + fx(x01Avg(legs)) + '</b><small>F9 ' + fx(x01F9(legs)) + '</small></td><td>' + pct(x01Co(legs)) + '</td>');
  const legTable = (m) => '<table><tr><th>Leg</th><th>Lotki</th>' + (wide ? '<th>Średnia</th><th>First 9</th>' : '<th>Śr. <small>F9</small></th>') + '<th title="Najwyższa tura w legu">Tura <small>najw.</small></th><th title="Checkout, pod nim trafione / wszystkie próby na double">CO <small>próby</small></th></tr>' +
    m.legs.map((l, i) => '<tr><td>' + (i + 1) + (m.opp === 'solo' ? '' : l.won ? ' <b style="color:' + COLORS.good + '">wygrany</b>' : ' <span style="color:' + COLORS.bad + '">przegrany</span>') + '</td><td>' + l.darts + '</td>' +
      '<td><b>' + fx(x01Avg([l])) + '</b>' + (wide ? '</td><td>' + fx(x01F9([l])) : '<small>F9 ' + fx(x01F9([l])) + '</small>') + '</td><td>' + (l.hi || 0) + '</td>' +
      '<td>' + (l.finPts ? '<b>' + l.finPts + '</b>' : '–') + (l.co ? '<small>' + (l.coHit || 0) + '/' + l.co + '</small>' : '') + '</td></tr>').join('') + '</table>';
  const cols = wide ? 6 : 3;
  return '<table class="ads-matches"><tr>' + (wide ? '<th>Mecz</th><th>Rywal</th><th>Wynik w legach</th><th>Średnia</th><th>First 9</th><th>CO%</th>' : '<th>Mecz</th><th>Śr. <small>F9</small></th><th>CO%</th>') + '</tr>' +
    days.map((d) => '<tr class="ads-mday"><td' + (wide ? ' colspan="3"' : '') + '><b>' + esc(day(d.at)) + '</b><small>' + x01sPl(d.matches.length, 'mecz', 'mecze', 'meczów') + ' · ' + x01sLegs(d.legs.length) + '</small></td>' + nums(d.legs) + '</tr>' +
      d.matches.map((m) => {
        const open = x01sOpen.has(m.id);
        const btn = (inner) => '<button class="ads-mbtn" aria-expanded="' + open + '" title="Pokaż legi">' + icon('chev', 14) + '<span>' + inner + '</span></button>';
        return '<tr class="ads-match' + tone(m) + '" data-ads-action="match" data-id="' + esc(m.id) + '"><td>' + (wide
          ? btn(time(m.at)) + '</td><td><span class="ads-rival">' + rivalIcon(m) + esc(rival(m)) + '</span></td><td>' + result(m) + '</td>'
          : btn(time(m.at) + ' · ' + result(m) + '<small class="ads-rival">' + rivalIcon(m) + esc(rival(m)) + '</small>') + '</td>') + nums(m.legs) + '</tr>' +
          '<tr class="ads-mlegs"' + (open ? '' : ' hidden') + '><td colspan="' + cols + '">' + legTable(m) + '</td></tr>';
      }).join('')).join('') + '</table>';
}

registerModule({
  id: 'x01sessions',
  name: 'X01 sesje',
  group: 'x01', tab: 'Sesje',
  variant: 'X01',
  dataVersion: 4, // 2: key raz na mecz; 3: won z winnerPlayerId; 4: rywal, najwyższa tura, checkout lega

  extract(s, idx) {
    const d = x01Extract(s, idx, ['won', 'darts', 'pts', 'f9', 'f9d', 'co', 'coHit', 'hi', 'finPts']);
    return d && Object.assign(d, x01Opponent(s, idx));
  },

  render(matches, ctx) {
    const all = x01Flat(matches);
    if (!all.length) return 'Brak zakończonych legów X01.';
    const g = x01PickGroup(all, ctx);
    const sessions = x01Sessions(g.legs).map((se) => ({ at: se.at, n: se.legs.length, won: se.legs.filter((l) => l.won).length, avg: x01Avg(se.legs), f9: x01F9(se.legs), co: x01Co(se.legs) }));
    const best = sessions.reduce((a, b) => (b.avg > a.avg ? b : a));
    const last = sessions[sessions.length - 1];
    const prev5 = sessions.slice(-6, -1);
    const prevAvg = prev5.length ? prev5.reduce((a, x) => a + x.avg, 0) / prev5.length : null;

    const chart = (n, w, h) => lineChart(sessions.slice(-n).map((x) => ({ v: Math.round(x.avg * 10) / 10, at: x.at })), {
      roll: 5, best: 'max', width: w, height: h, labels: { value: 'średnia sesji', roll: 'średnia z 5 sesji', best: 'najlepsza' },
    }) + (sessions.length > n ? '<div style="color:#9ca3af;font-size:11px">wykres: ostatnie ' + n + ' sesji</div>' : '');
    const stats = '<div style="margin-top:6px">Średnia ogółem: <b>' + fx(x01Avg(g.legs)) + '</b> · First 9: <b>' + fx(x01F9(g.legs)) + '</b></div>' +
      '<div>Ostatnia sesja: <b>' + fx(last.avg) + '</b>' + (prevAvg != null ? ' vs średnia 5 poprzednich ' + fx(prevAvg) + ' ' + uiDelta(last.avg - prevAvg) : '') + '</div>' +
      '<div style="color:#9ca3af;font-size:12px">' + sessions.length + ' sesji · ' + g.legs.length + ' legów · sesja = przerwa ≤ ' + getSetting('sessionGapMin') + ' min</div>';
    const days = x01sByDay(matches.filter((m) => m.data.key === g.key));
    const shown = (ctx.wide ? X01S_DAYS : X01S_DAYS / 2) + x01sMore;
    const list = uiCard('Mecze według dni', 'act', x01sMatchTable(days.slice(0, shown), ctx.wide) +
      (days.length > shown ? '<div class="ads-more"><button class="ads-btn" data-ads-action="more">Pokaż starsze (' + x01sPl(days.length - shown, 'dzień', 'dni', 'dni') + ')</button></div>' : ''), 'ads-span');
    let html = g.html;

    if (ctx.wide) {
      // pełny ekran: podsumowanie | duży wykres (2 kolumny) | pełna tabela sesji
      const wins = g.legs.filter((l) => l.won).length;
      html += uiCard('Najlepsza sesja', 'x01', uiBig(fx(best.avg), fmtDate(best.at) + ', ' + best.n + ' legów') +
        stats.replace(/<div style="color:#9ca3af;font-size:12px">.*$/, '') +
        '<div>Wygrane legi: <b>' + wins + '/' + g.legs.length + '</b> ' + pct((wins / g.legs.length) * 100) + '</div>' +
        '<div style="color:#9ca3af;font-size:12px">' + sessions.length + ' sesji · sesja = przerwa ≤ ' + getSetting('sessionGapMin') + ' min</div>');
      if (sessions.length >= 2) html += uiCard('Średnia sesji w czasie', 'other', chart(120, 640, 230), 'ads-span2');
      html += list;
      return html;
    }

    html += uiBox(
      uiBig(fx(best.avg), 'najlepsza sesja (' + fmtDate(best.at) + ', ' + best.n + ' legów)') + stats + chart(60));
    html += list;
    return html;
  },

  onAction(name, el, ctx) {
    if (name === 'more') { x01sMore += X01S_DAYS; ctx.rerender(); return; }
    if (name !== 'match') return;
    // bez ponownego renderu: przewinięcie i fokus zostają na miejscu
    const id = el.dataset.id, open = !x01sOpen.has(id);
    if (open) x01sOpen.add(id); else x01sOpen.delete(id);
    el.nextElementSibling.hidden = !open;
    el.querySelector('.ads-mbtn').setAttribute('aria-expanded', String(open));
  },

  summary(matches, newIds) {
    const all = x01Flat(matches);
    const fresh = x01Flat(matches.filter((m) => newIds.indexOf(m.id) >= 0));
    if (!fresh.length) return null;
    const key = fresh[fresh.length - 1].key;
    const same = all.filter((l) => l.key === key);
    const sessions = x01Sessions(same);
    const cur = sessions[sessions.length - 1];
    const prev = sessions.slice(-6, -1);
    const prevAvg = prev.length ? mean(prev.map((se) => x01Avg(se.legs))) : null;
    const now = x01Avg(fresh), sess = x01Avg(cur.legs);
    return 'Mecz: <b>' + fx(now) + '</b> śr. (' + fresh.filter((l) => l.won).length + '/' + fresh.length + ' legów) · sesja: <b>' + fx(sess) + '</b>' +
      (prevAvg != null ? ' ' + uiDelta(sess - prevAvg) + ' vs 5 poprzednich (' + fx(prevAvg) + ')' : '');
  },
});

// ===== src/modules/x01checkout.js =====
// ---------------------------------------------------------------------------
// modules/x01checkout.js – X01: checkout % w czasie + doubles, na których kończę
//
// Checkout % = checkoutsHit / checkouts z legStats (te same liczby co w Autodarts).
// Tabela doubles liczona z rzutów: próba na Dn = lotka rzucona przy pozostałych 2n (≤ 40) albo 50 (DB).
// Może się nieznacznie różnić od liczby prób Autodarts (inna definicja próby). Tylko double-out.
// ---------------------------------------------------------------------------

const X01C_ROWS = 8;       // okienko: tyle pól od razu, reszta po „Pokaż resztę”
let x01cAll = false;       // do przeładowania strony

registerModule({
  id: 'x01checkout',
  name: 'X01 checkout',
  group: 'x01', tab: 'Checkout',
  variant: 'X01',
  dataVersion: 2, // 2: key raz na mecz

  extract(s, idx) {
    return x01Extract(s, idx, ['co', 'coHit', 'fin', 'finPts', 'att']);
  },

  render(matches, ctx) {
    const all = x01Flat(matches);
    if (!all.length) return 'Brak zakończonych legów X01.';
    const g = x01PickGroup(all, ctx);
    const legs = g.legs;
    let html = g.html;
    if (!/Double-out/.test(g.key)) return html + '<div style="margin-top:8px">Checkout liczony tylko dla Double-out.</div>';

    const sessions = x01Sessions(legs).map((se) => ({ at: se.at, co: x01Co(se.legs), att: se.legs.reduce((a, l) => a + (l.co || 0), 0) })).filter((x) => x.att > 0);
    const finished = legs.filter((l) => l.fin);
    const hiCo = finished.reduce((a, l) => (!a || l.finPts > a.finPts ? l : a), null);
    const last50 = legs.slice(-50);

    const coChart = (w, h) => lineChart(sessions.slice(-(ctx.wide ? 120 : 60)).map((x) => ({ v: Math.round(x.co * 10) / 10, at: x.at })), {
      roll: 5, best: 'max', width: w, height: h, fmtValue: (v) => v + '%', labels: { value: 'CO% sesji', roll: 'średnia z 5 sesji', best: 'najlepsza' },
    });
    const sum = uiBig(pct(x01Co(legs)), 'checkout % ogółem (' + legs.reduce((a, l) => a + (l.coHit || 0), 0) + '/' + legs.reduce((a, l) => a + (l.co || 0), 0) + ')') +
      '<div style="margin-top:6px">Ostatnie 50 legów: <b>' + pct(x01Co(last50)) + '</b></div>' +
      (hiCo ? '<div>Najwyższy checkout: <b>' + hiCo.finPts + '</b> (' + esc(hiCo.fin) + ', ' + fmtDate(hiCo.at) + ')</div>' : '') +
      (finished.length ? '<div>Średni checkout: <b>' + fx(mean(finished.map((l) => l.finPts))) + '</b></div>' : '');
    const wch = ctx.wide ? coChart(640, 230) : '';
    if (ctx.wide) html += uiCard('Checkout', 'rc', sum) + (wch ? uiCard('CO% sesji w czasie', 'other', wch, 'ads-span2') : ''); // pusty wykres (< 2 sesji) = bez karty
    else html += uiBox(sum + coChart());

    // doubles: kończące legi + próby/trafienia z rzutów
    const dbl = {};
    for (const l of legs) {
      for (const k of Object.keys(l.att || {})) { const d = dbl[k] || (dbl[k] = { a: 0, h: 0, f: 0 }); d.a += l.att[k][0]; d.h += l.att[k][1]; }
      if (l.fin) (dbl[l.fin] || (dbl[l.fin] = { a: 0, h: 0, f: 0 })).f++;
    }
    const rows = Object.keys(dbl).filter((k) => dbl[k].a || dbl[k].f).sort((a, b) => dbl[b].f - dbl[a].f || dbl[b].a - dbl[a].a);
    if (ctx.wide) {
      // pełny ekran: tarcza ze skutecznością na każdym doublu + pełna tabela obok
      const st = {};
      for (const k of Object.keys(dbl)) { const n = k === 'DB' ? 25 : +k.slice(1); if (n && dbl[k].a) st[n] = { h: dbl[k].h, a: dbl[k].a }; }
      html += uiCard('Skuteczność na doublach', 'map', '<div class="ads-sticky">' + boardDoublesSvg(st, 320) +
        '<div style="font-size:11px;color:#9ca3af;text-align:center">liczba = % trafień · kolor względem Twojej średniej: <span style="color:#ef4444">●</span> słabiej <span style="color:#facc15">●</span> średnio <span style="color:#22c55e">●</span> lepiej · najedź na pole</div></div>');
      const avgR = x01Co(legs) / 100;
      html += uiCard('Doubles, na których kończę', 'rc',
        '<table><tr><th>Pole</th><th>Zakończenia</th><th>Próby</th><th>Trafione</th><th>Skuteczność</th></tr>' +
        rows.slice(0, 21).map((k) => { const d = dbl[k]; return '<tr><td>' + esc(k) + '</td><td><b>' + d.f + '</b></td><td>' + d.a + '</td><td>' + d.h + '</td><td>' + (d.a ? '<b style="color:' + boardRateColor(d.h / d.a, avgR) + '">' + pct((d.h / d.a) * 100) + '</b>' : '–') + '</td></tr>'; }).join('') +
        '</table><div style="color:#9ca3af;font-size:11px;margin-top:6px">Próba = lotka przy pozostałych 2n (≤ 40) albo 50.</div>', 'ads-span2');
      return html;
    }
    html += '<div style="margin-top:8px;padding-top:8px;border-top:1px solid #333;font-size:12px;color:#9ca3af">Doubles, na których kończę (próba = lotka przy pozostałych 2n / 50):</div>' +
      '<table><tr><th>Pole</th><th>Zakończenia</th><th>Skuteczność <small>trafione/próby</small></th></tr>' +
      rows.slice(0, x01cAll ? rows.length : X01C_ROWS).map((k) => { const d = dbl[k]; return '<tr title="' + esc(k + '\nZakończone legi: ' + d.f + '\nPróby: ' + d.a + ', trafione: ' + d.h + (d.a ? ' (' + pct((d.h / d.a) * 100) + ')' : '')) + '"><td>' + esc(k) + '</td><td><b>' + d.f + '</b></td><td>' + (d.a ? pct((d.h / d.a) * 100) + uiMeter(d.h / d.a, boardRateColor(d.h / d.a, x01Co(legs) / 100)) + '<small>' + d.h + '/' + d.a + '</small>' : '–') + '</td></tr>'; }).join('') +
      '</table>' + (!x01cAll && rows.length > X01C_ROWS ? '<div class="ads-more"><button class="ads-btn" data-ads-action="more">Pokaż resztę (' + (rows.length - X01C_ROWS) + ')</button></div>' : '');
    return html;
  },

  onAction(name, el, ctx) { if (name === 'more') { x01cAll = true; ctx.rerender(); } },

  summary(matches, newIds) {
    const all = x01Flat(matches.filter((m) => newIds.indexOf(m.id) < 0));
    const fresh = x01Flat(matches.filter((m) => newIds.indexOf(m.id) >= 0));
    if (!fresh.length) return null;
    const hiBefore = Math.max(0, ...all.filter((l) => l.fin).map((l) => l.finPts));
    const hiNow = Math.max(0, ...fresh.filter((l) => l.fin).map((l) => l.finPts));
    return 'Checkout: <b>' + pct(x01Co(fresh)) + '</b> (ogółem ' + pct(x01Co(all)) + ')' +
      (hiNow > hiBefore && hiBefore > 0 ? ' · <b style="color:#22c55e">🏆 najwyższy checkout ' + hiNow + '</b>' : '');
  },
});

// ===== src/modules/x01profile.js =====
// ---------------------------------------------------------------------------
// modules/x01profile.js – X01: profil lega (first 9 vs reszta, lotki na wygranego lega, 100+/140+/180)
// ---------------------------------------------------------------------------

registerModule({
  id: 'x01profile',
  name: 'X01 profil lega',
  group: 'x01', tab: 'Profil lega',
  variant: 'X01',
  dataVersion: 3, // 2: key raz na mecz; 3: won z winnerPlayerId

  extract(s, idx) {
    return x01Extract(s, idx, ['won', 'darts', 'pts', 'f9', 'f9d', 't100', 't140', 't180', 'hi']);
  },

  render(matches, ctx) {
    const all = x01Flat(matches);
    if (!all.length) return 'Brak zakończonych legów X01.';
    const g = x01PickGroup(all, ctx);
    const legs = g.legs;
    const won = legs.filter((l) => l.won);
    const bestLeg = won.reduce((a, l) => (!a || l.darts < a.darts ? l : a), null);
    const rest = legs.filter((l) => l.darts > l.f9d);
    const restAvg = rest.length ? (rest.reduce((a, l) => a + l.pts - l.f9, 0) / rest.reduce((a, l) => a + l.darts - l.f9d, 0)) * 3 : null;
    const sum = (k) => legs.reduce((a, l) => a + (l[k] || 0), 0);
    const hiTurn = legs.reduce((a, l) => (!a || l.hi > a.hi ? l : a), null);

    let html = g.html;
    const box = (title, ic, inner) => (ctx.wide ? uiCard(title, ic, inner) : uiBox(inner));
    html += box('Najkrótszy wygrany leg', 'x01', 
      (bestLeg ? uiBig(bestLeg.darts + ' lotek', 'najkrótszy wygrany leg (' + fmtDate(bestLeg.at) + ')') : '<div>Brak wygranych legów.</div>') +
      '<div style="margin-top:6px">Wygrane legi: <b>' + won.length + '</b>/' + legs.length + (won.length ? ' · Lotek na wygrany leg: <b>' + fx(mean(won.map((l) => l.darts))) + '</b>' : '') + '</div>' +
      '<div>First 9: <b>' + fx(x01F9(legs)) + '</b> · po 9 lotkach: <b>' + fx(restAvg) + '</b>' + (restAvg != null ? ' (' + uiDelta(restAvg - x01F9(legs)) + ')' : '') + '</div>' +
      (hiTurn ? '<div>Najwyższa tura: <b>' + hiTurn.hi + '</b> (' + fmtDate(hiTurn.at) + ')</div>' : ''));

    // 100+/140+/180 na leg
    // kafelki: razem, pod spodem na leg (ogółem / ostatnie 20 legów)
    const l20 = legs.slice(-20);
    html += uiCard('Wysokie tury', 'up', '<div>' + [['100+', 't100'], ['140+', 't140'], ['180', 't180']].map(([lab, k]) =>
      lab + ': <b>' + sum(k) + '</b> ' + fx(sum(k) / legs.length, 2) + ' na leg<br>ost. 20: ' + fx(l20.reduce((a, l) => a + (l[k] || 0), 0) / l20.length, 2)).join(' · ') + '</div>');

    // rozkład lotek na wygrany leg + wykres
    if (won.length) {
      const bins = [[0, 15, '≤15'], [16, 18, '16–18'], [19, 21, '19–21'], [22, 24, '22–24'], [25, 30, '25–30'], [31, 39, '31–39'], [40, 1e9, '40+']];
      const maxN = Math.max(...bins.map(([a, b]) => won.filter((l) => l.darts >= a && l.darts <= b).length));
      const bars = bins.map(([a, b, lab]) => {
          const n = won.filter((l) => l.darts >= a && l.darts <= b).length;
          return '<div title="' + esc(lab + ' lotek\n' + n + ' z ' + won.length + ' wygranych legów (' + pct((n / won.length) * 100) + ')') + '" style="display:flex;align-items:center;gap:6px;font-size:12px"><span style="width:44px;color:#9ca3af">' + lab + '</span>' +
            '<span style="flex:1;background:#1f2937;height:10px;border-radius:3px"><span style="display:block;height:10px;border-radius:3px;background:#3b82f6;width:' + (maxN ? (n / maxN) * 100 : 0) + '%"></span></span><b style="width:24px;text-align:right">' + n + '</b></div>';
        }).join('');
      const chart = (w, h) => lineChart(won.slice(ctx.wide ? -200 : -100).map((l) => ({ v: l.darts, at: l.at })), {
        roll: 5, best: 'min', width: w, height: h, fmtValue: (v) => v + ' lotek', labels: { value: 'lotki w wygranym legu', roll: 'średnia z 5', best: 'najkrótszy' },
      });
      if (ctx.wide) html += uiCard('Lotki na wygrany leg', 'x01', bars) + uiCard('Lotki w wygranym legu – ostatnie 200', 'other', chart(900, 220), 'ads-span');
      else html += '<div style="margin-top:8px;padding-top:8px;border-top:1px solid #333;font-size:12px;color:#9ca3af">Lotki na wygrany leg:</div>' + bars + chart();
    }
    return html;
  },
});

// ===== src/modules/x01bots.js =====
// ---------------------------------------------------------------------------
// modules/x01bots.js – X01: wyniki według rywala (bot danego poziomu / człowiek / gość / solo)
//
// Poziom bota = players[].cpuPPR (średnia bota na 3 lotki). Wygrane legi z winnerPlayerId,
// wygrany mecz z matchStats[].legsWon/setsWon. Średnie z legStats (punkty / lotki × 3).
// ---------------------------------------------------------------------------

registerModule({
  id: 'x01bots',
  name: 'X01 rywale',
  group: 'x01', tab: 'Rywale',
  variant: 'X01',
  dataVersion: 1,

  extract(s, idx) {
    const players = s.players || [];
    const me = players[idx];
    if (!me) return null;
    const others = players.filter((p) => p.id !== me.id);
    const { opp, ppr } = x01Opponent(s, idx);
    const games = (s.games || []).filter((g) => g.finishedAt);
    if (!games.length) return null;
    const lw = games.filter((g) => g.winnerPlayerId === me.id).length;
    const ms = (s.matchStats || []);
    const mine = ms.find((x) => x.playerId === me.id);
    const best = (x) => (x ? (x.setsWon || 0) * 1000 + (x.legsWon || 0) : 0);
    const mw = others.length ? !!mine && ms.filter((x) => x.playerId !== me.id).every((x) => best(mine) > best(x)) : null;
    const sum = (pid, k) => { let v = 0; for (const ls of s.legStats || []) for (const x of ls.stats || []) if (x.playerId === pid) v += x[k] || 0; return v; };
    const o1 = others.length === 1 ? others[0].id : null;
    return {
      key: x01Key(s.settings), opp, ppr, lw, lt: games.length, mw,
      pts: sum(me.id, 'score'), darts: sum(me.id, 'dartsThrown'),
      oPts: o1 ? sum(o1, 'score') : 0, oDarts: o1 ? sum(o1, 'dartsThrown') : 0,
    };
  },

  render(matches, ctx) {
    if (!matches.length) return 'Brak meczów X01.';
    // grupa ustawień (501/301…) – ten sam przełącznik co w innych zakładkach X01
    const g = x01PickGroup(matches.map((m) => Object.assign({ at: m.finishedAt }, m.data)), ctx);
    const list = g.legs;
    const label = (d) => (d.opp === 'bot' ? 'Bot ' + d.ppr : d.opp === 'human' ? 'Gracze online/znajomi' : d.opp === 'guest' ? 'Gość lokalny' : d.opp === 'multi' ? '3+ graczy' : 'Solo');
    const order = (d) => (d.opp === 'bot' ? d.ppr : d.opp === 'human' ? 1000 : d.opp === 'guest' ? 1001 : d.opp === 'multi' ? 1002 : 1003);
    const groups = {};
    for (const d of list) (groups[label(d)] = groups[label(d)] || []).push(d);
    const keys = Object.keys(groups).sort((a, b) => order(groups[a][0]) - order(groups[b][0]));
    const avg3 = (p, d) => (d ? (p / d) * 3 : null);

    const wrap = (inner) => (ctx.wide ? uiCard('Wyniki według rywala', 'x01', inner, 'ads-span2') : uiBox(inner));
    const allW = list.reduce((s, d) => s + (d.opp === 'solo' ? 0 : d.lw), 0), allT = list.reduce((s, d) => s + (d.opp === 'solo' ? 0 : d.lt), 0);
    let html = g.html + wrap((allT ? uiBig(pct((allW / allT) * 100), 'wygranych legów z rywalami (' + allW + '/' + allT + ')') : '') +
      '<table><tr><th>Rywal</th><th>Legi</th><th>Mecze</th><th>Średnia <small>moja vs rywal</small></th></tr>' +
      keys.map((k) => {
        const a = groups[k];
        const ml = a.filter((d) => d.mw != null), mw = ml.filter((d) => d.mw).length;
        const lw = a.reduce((s, d) => s + d.lw, 0), lt = a.reduce((s, d) => s + d.lt, 0);
        const my = avg3(a.reduce((s, d) => s + d.pts, 0), a.reduce((s, d) => s + d.darts, 0));
        const op = avg3(a.reduce((s, d) => s + d.oPts, 0), a.reduce((s, d) => s + d.oDarts, 0));
        const rate = (w, n) => '<b>' + pct((w / n) * 100) + '</b>' + uiMeter(w / n) + '<small>' + w + '/' + n + '</small>';
        return '<tr title="' + esc(k + '\nLegi: ' + lw + ' z ' + lt + ' (' + pct((lw / lt) * 100) + ')' + (ml.length ? '\nMecze: ' + mw + ' z ' + ml.length : '') + '\nŚrednia: ' + fx(my) + (op != null ? ' vs ' + fx(op) + ' rywala' : '')) + '"><td>' + esc(k) + '</td><td>' + rate(lw, lt) + '</td><td>' + (ml.length ? rate(mw, ml.length) : a.length + '<small>meczów</small>') + '</td>' +
          '<td><b>' + fx(my) + '</b>' + (op != null ? '<small>vs ' + fx(op) + '</small>' : '') + '</td></tr>';
      }).join('') + '</table>');

    // podpowiedź: z którym botem grać
    const bots = keys.filter((k) => groups[k][0].opp === 'bot').map((k) => {
      const a = groups[k], lw = a.reduce((s, d) => s + d.lw, 0), lt = a.reduce((s, d) => s + d.lt, 0);
      return { k, ppr: a[0].ppr, rate: lt ? lw / lt : 0, lt };
    }).filter((b) => b.lt >= 10);
    if (bots.length) {
      const row = (b) => {
        const [ic, kind, text] = b.rate >= 0.7 ? ['up', 'info', 'Za łatwy – pora na mocniejszego'] : b.rate <= 0.3 ? ['down', 'warn', 'Za trudny – wróć do niego później'] : ['check', 'good', 'Wyrównany poziom – dobry do gry'];
        return '<div class="ads-note-row">' + uiBadge(ic, kind) + '<div><b>' + esc(b.k) + '</b><small>' + text + '</small></div><b>' + pct(b.rate * 100) + '</b></div>';
      };
      const tips = bots.map(row).join('') + '<div style="color:#9ca3af;font-size:11px">% wygranych legów. Tylko boty z co najmniej 10 legami; za łatwy od 70%, za trudny do 30%.</div>';
      html += uiCard('Dobór bota', 'bot', tips);
    }
    return html;
  },
});

// ===== src/modules/heatmap.js =====
// ---------------------------------------------------------------------------
// modules/heatmap.js – mapa rzutów (współrzędne lotek z /stats, tylko lotki „detected”)
//
// Tryby:
//   score   – X01, lotki „detected” przy pozostałych > 170. Zamiaru nie znamy: lotki z górnej połowy
//             tarczy przypisujemy do T20, z dolnej do T19 (przybliżenie; T18/T17 też tu wpadają).
//             % pól, średnie przesunięcie względem środka celu (≤ 10 cm) i promień 50% / 80% lotek
//   doubles – próby na double (X01: lotka przy pozostałych 2n ≤ 40; Bob's 27: cel rundy),
//             w układzie celu: do środka / poza tarczę / w bok
// Rysunek obejmuje CAŁY wybrany okres: kropki (przy > 500 lotkach równomierna próbka z całego okresu,
// nie ostatnie 500 – inaczej zakresy wyglądały tak samo) albo mapa gęstości ze wszystkich lotek.
// Moduł „surowy”: liczy z magazynu IndexedDB przy renderze, nic nie zapisuje.
// ---------------------------------------------------------------------------

registerModule({
  id: 'heatmap',
  name: 'Mapa rzutów',
  group: 'map',
  raw: true,
  variants: ['X01', "Bob's 27"],

  render(raws, ctx) {
    const mode = ctx.opt('mode', 'score');
    const range = ctx.opt('range', 'all');
    const since = range === 'all' ? 0 : Date.now() - Number(range) * 86400000;
    const recent = raws.filter((s) => new Date(s.finishedAt).getTime() >= since);
    let html = ctx.buttons('mode', mode, [{ v: 'score', label: 'Punktowanie' }, { v: 'doubles', label: 'Doubles' }]) +
      ctx.buttons('range', range, [{ v: 'all', label: 'cały okres' }, { v: '30', label: '30 dni' }, { v: '7', label: '7 dni' }]);
    if (!recent.length) return html + '<div style="margin-top:8px">Brak meczów w tym okresie (albo dane jeszcze się pobierają).</div>';
    html += mode === 'doubles' ? heatDoubles(recent, ctx) : heatScoring(recent, ctx);
    // pełny ekran: porównanie okresów (liczone tylko wtedy)
    if (ctx.wide) html += mode === 'doubles' ? heatCompareDoubles(raws, ctx) : heatCompareScoring(raws, ctx);
    return html;
  },
});

const heatOk = (d) => d.coords && d.entry === 'detected';
const HEAT_MAX_DOTS = 500;

/** Równomierna próbka z całej listy (zachowuje kolejność), najwyżej max elementów. */
function heatSample(list, max) {
  if (list.length <= max) return list;
  const out = [], step = list.length / max;
  for (let i = 0; i < max; i++) out.push(list[Math.floor(i * step)]);
  return out;
}

/** Podpis pod rysunkiem: ile lotek pokazuje. */
const heatCaption = (n, dots) => (dots ? (n > HEAT_MAX_DOTS ? 'próbka ' + HEAT_MAX_DOTS + ' z ' + n + ' lotek (równo z całego okresu)' : n + ' lotek') : 'wszystkie ' + n + ' lotek z okresu');

/** Lotki punktowania (pozostało > 170, z pozycją) dla celu aim: górna połowa = T20, dolna = T19. */
function heatScoreDarts(raws, aim) {
  const out = [];
  for (const s of raws) if (s.variant === 'X01') for (const d of x01Darts(s, myPlayerIndex(s))) if (d.rem > 170 && heatOk(d) && (aim === 20 ? d.coords.y >= 0 : d.coords.y < 0)) out.push(d);
  return out;
}

/** Okresy do porównania na pełnym ekranie. */
const heatPeriods = (raws) => [['Cały okres', raws], ['30 dni', raws.filter((s) => Date.now() - new Date(s.finishedAt) < 30 * 86400000)], ['7 dni', raws.filter((s) => Date.now() - new Date(s.finishedAt) < 7 * 86400000)]];

/** Tabela porównania: rows = [[etykieta, fn(stat) → tekst]], cols = [[nazwa, stat | null]]. */
function heatCompareTable(title, cols, rows, note) {
  return '<div style="margin-top:8px;padding-top:8px;border-top:1px solid #333;font-size:12px;color:#9ca3af">' + title + ':</div>' +
    '<table><tr><th></th>' + cols.map(([c]) => '<th>' + c + '</th>').join('') + '</tr>' +
    rows.map(([l, f]) => '<tr><td>' + l + '</td>' + cols.map(([, st]) => '<td>' + (st ? f(st) : '–') + '</td>').join('') + '</tr>').join('') + '</table>' +
    (note ? '<div style="color:#9ca3af;font-size:11px;margin-top:4px">' + note + '</div>' : '');
}

function heatCompareScoring(raws, ctx) {
  const aim = ctx.opt('aim', '20') === '19' ? 19 : 20, side = aim === 20 ? [1, 5] : [3, 7];
  const T = boardTargetXY(aim, 3);
  const stat = (darts) => {
    const n = darts.length;
    if (n < 10) return null;
    const c = (f) => darts.filter(f).length / n * 100;
    const dist = (d) => Math.hypot(d.coords.x - T.x, d.coords.y - T.y) * BOARD_MM;
    const near = darts.filter((d) => dist(d) <= 100), ds = darts.map(dist).sort((p, q) => p - q);
    return { n, t: c((d) => d.seg.number === aim && d.seg.multiplier === 3), any: c((d) => d.seg.number === aim), side: c((d) => side.indexOf(d.seg.number) >= 0), miss: c((d) => !d.seg.multiplier),
      mx: (mean(near.map((d) => d.coords.x - T.x)) || 0) * BOARD_MM, my: (mean(near.map((d) => d.coords.y - T.y)) || 0) * BOARD_MM, r50: ds[Math.floor(n / 2)] };
  };
  const cols = heatPeriods(raws).map(([l, rs]) => [l, stat(heatScoreDarts(rs, aim))]);
  return heatCompareTable('Porównanie okresów (T' + aim + ')', cols, [
    ['Lotki', (s) => s.n], ['T' + aim, (s) => '<b>' + pct(s.t) + '</b>'], ['Cała ' + aim, (s) => pct(s.any)], [side.join('/'), (s) => pct(s.side)], ['Pudło', (s) => pct(s.miss)],
    ['Przesunięcie', (s) => heatArrows(s.mx, s.my)], ['Promień 50%', (s) => fx(s.r50, 0) + ' mm'],
  ], 'Okres z mniej niż 10 lotkami pomijamy.');
}

function heatScoring(raws, ctx) {
  const aim = ctx.opt('aim', '20') === '19' ? 19 : 20;
  const side = aim === 20 ? [1, 5] : [3, 7];
  const all = [];
  for (const s of raws) if (s.variant === 'X01') for (const d of x01Darts(s, myPlayerIndex(s))) if (d.rem > 170 && heatOk(d)) all.push(d);
  const darts = all.filter((d) => (aim === 20 ? d.coords.y >= 0 : d.coords.y < 0));
  const up = all.filter((d) => d.coords.y >= 0).length;
  const view = ctx.opt('view', 'dots');
  const head = ctx.buttons('aim', String(aim), [{ v: '20', label: 'T20 (' + up + ')' }, { v: '19', label: 'T19 (' + (all.length - up) + ')' }]) +
    ctx.buttons('view', view, [{ v: 'dots', label: 'kropki' }, { v: 'heat', label: 'gęstość' }]);
  if (!darts.length) return head + '<div style="margin-top:8px">Brak lotek z pozycją w tej części tarczy.</div>';
  const n = darts.length;
  const cnt = (f) => darts.filter(f).length;
  const is = (d, num, mult) => d.seg.number === num && (mult == null || d.seg.multiplier === mult);
  const isSide = (d) => side.indexOf(d.seg.number) >= 0;
  const treble = cnt((d) => is(d, aim, 3)), any = cnt((d) => is(d, aim)), sd = cnt(isSide), miss = cnt((d) => !d.seg.multiplier);
  const T = boardTargetXY(aim, 3);
  const dist = (d) => Math.hypot(d.coords.x - T.x, d.coords.y - T.y) * BOARD_MM;
  const near = darts.filter((d) => dist(d) <= 100);
  const mx = (mean(near.map((d) => d.coords.x - T.x)) || 0) * BOARD_MM, my = (mean(near.map((d) => d.coords.y - T.y)) || 0) * BOARD_MM;
  const ds = darts.map(dist).sort((p, q) => p - q);
  const r50 = ds[Math.floor(n / 2)], r80 = ds[Math.floor(n * 0.8)];
  const C = { t: '#22c55e', s: '#3b82f6', side: '#f59e0b', other: '#f87171', miss: '#64748b' };
  const color = (d) => (is(d, aim, 3) ? C.t : is(d, aim) ? C.s : isSide(d) ? C.side : !d.seg.multiplier ? C.miss : C.other);
  const parts = [
    { label: 'T' + aim, v: treble, color: C.t }, { label: aim + ' S/D', v: any - treble, color: C.s }, { label: side.join('/'), v: sd, color: C.side },
    { label: 'inne', v: n - any - sd - miss, color: C.other }, { label: 'pudło', v: miss, color: C.miss },
  ];

  return head + uiBox(
    uiBig(pct((treble / n) * 100), 'lotek w T' + aim + ' (' + treble + '/' + n + ', przy pozostałych > 170)') +
    '<div style="margin-top:8px">' + uiStack(parts, n) + '</div>' + uiLegend(parts, n) +
    (view === 'heat'
      ? boardSvg([], null, darts.map((d) => d.coords)) +
        '<div style="font-size:11px;color:#9ca3af">Gęstość: <span style="color:#3b82f6">●</span> rzadko → <span style="color:#facc15">●</span> → <span style="color:#ef4444">●</span> najczęściej · ' + heatCaption(n, false) + '.</div>'
      : boardSvg(heatSample(darts, HEAT_MAX_DOTS).map((d) => ({ x: d.coords.x, y: d.coords.y, color: color(d) }))) +
        '<div style="font-size:11px;color:#9ca3af">Kolory jak w pasku wyżej · ' + heatCaption(n, true) + '.</div>') +
    '<div>Cała ' + aim + ': <b>' + pct((any / n) * 100) + '</b> S/D/T · Przesunięcie: <b>' + heatArrows(mx, my) + '</b> lotki ≤ 10 cm od T' + aim + ' · Promień 50% / 80%: <b>' + fx(r50, 0) + ' / ' + fx(r80, 0) + ' mm</b> od środka T' + aim + '</div>' +
    '<div style="font-size:11px;color:#9ca3af">API nie podaje, w co celowałeś: górna połowa tarczy liczy się jako T20, dolna jako T19.</div>') +
    // pełny ekran: drugi widok obok (kropki i gęstość naraz)
    (ctx.wide ? uiBox('<div style="font-size:12px;color:#9ca3af">' + (view === 'heat' ? 'Kropki · ' + heatCaption(n, true) : 'Gęstość · ' + heatCaption(n, false)) + '</div>' +
      (view === 'heat' ? boardSvg(heatSample(darts, HEAT_MAX_DOTS).map((d) => ({ x: d.coords.x, y: d.coords.y, color: color(d) }))) : boardSvg([], null, darts.map((d) => d.coords)))) : '');
}

/** Średnie przesunięcie jako strzałki: x (+ w prawo), y (+ w górę), mm. */
function heatArrows(x, y) {
  const a = (v, pos, neg) => (Math.abs(v) < 1 ? '' : (v > 0 ? pos : neg) + fx(Math.abs(v), 0));
  const s = [a(x, '→', '←'), a(y, '↑', '↓')].filter(Boolean).join(' ');
  return s ? s + ' mm' : 'w punkt';
}

/** Próby na double z pozycją: X01 (lotka przy pozostałych 2n ≤ 40) i Bob's 27 (cel rundy); src = all / x01 / bobs. */
function heatDoubleAtt(raws, src) {
  const att = []; // { n, seg, coords, entry }
  for (const s of raws) {
    const idx = myPlayerIndex(s);
    if (s.variant === 'X01' && src !== 'bobs') {
      for (const d of x01Darts(s, idx)) if (d.target && d.target !== 25) att.push({ n: d.target, seg: d.seg, coords: d.coords, entry: d.entry });
    }
    if (s.variant === "Bob's 27" && src !== 'x01') {
      const me = s.players[idx];
      for (const g of s.games || []) for (const r of bobsRounds(g, me && me.id)) {
        if (r.target === 25) continue;
        for (const th of r.throws) att.push({ n: r.target, seg: th.segment || {}, coords: th.coords, entry: th.entry });
      }
    }
  }
  return att.filter(heatOk);
}

/** Rodzaj próby na double: hit / in (do środka) / out (poza tarczę) / left / right. */
function heatDblCls(a) {
  if (a.seg.multiplier === 2 && a.seg.number === a.n) return 'hit';
  const o = boardPolarOffset(a.coords, a.n, 2);
  if (o.r > BOARD_R.dOut) return 'out';
  if (o.r < BOARD_R.dIn) return 'in';
  return o.tan > 0 ? 'right' : 'left';
}

function heatCompareDoubles(raws, ctx) {
  const src = ctx.opt('src', 'all');
  const stat = (pos) => {
    if (pos.length < 10) return null;
    const t = { hit: 0, in: 0, out: 0, left: 0, right: 0, n: pos.length };
    for (const a of pos) t[heatDblCls(a)]++;
    const offs = pos.map((a) => boardPolarOffset(a.coords, a.n, 2)).filter((o) => Math.hypot(o.rad, o.tan) <= 60);
    t.rad = mean(offs.map((o) => o.rad)) || 0; t.tan = mean(offs.map((o) => o.tan)) || 0;
    return t;
  };
  const p = (k) => (t) => pct((t[k] / t.n) * 100);
  const cols = heatPeriods(raws).map(([l, rs]) => [l, stat(heatDoubleAtt(rs, src))]);
  return heatCompareTable('Porównanie okresów (double)', cols, [
    ['Lotki', (t) => t.n], ['Trafione', (t) => '<b>' + p('hit')(t) + '</b>'], ['Do środka', p('in')], ['Poza tarczę', p('out')],
    ['W lewo', p('left')], ['W prawo', p('right')], ['Przesunięcie', (t) => heatArrows(t.tan, t.rad)],
  ], 'Przesunięcie w układzie celu: ↑ = poza tarczę, → = zgodnie z ruchem wskazówek.');
}

function heatDoubles(raws, ctx) {
  const src = ctx.opt('src', 'all');
  let html = ctx.buttons('src', src, [{ v: 'all', label: 'X01 + Bob\'s' }, { v: 'x01', label: 'X01' }, { v: 'bobs', label: 'Bob\'s 27' }]);
  const pos = heatDoubleAtt(raws, src);
  if (!pos.length) return html + '<div style="margin-top:8px">Brak prób na double z pozycją lotki.</div>';
  const cls = heatDblCls;
  const tally = (list) => { const t = { hit: 0, in: 0, out: 0, left: 0, right: 0, n: list.length }; for (const a of list) t[cls(a)]++; return t; };
  const T = tally(pos);
  const p = (v, n) => pct((v / (n || 1)) * 100);
  const offs = pos.map((a) => boardPolarOffset(a.coords, a.n, 2));
  const nearO = offs.filter((o) => Math.hypot(o.rad, o.tan) <= 60); // dalsze lotki nie przesuwają średniej
  const mRad = mean(nearO.map((o) => o.rad)) || 0, mTan = mean(nearO.map((o) => o.tan)) || 0;

  const C = { hit: '#22c55e', in: '#3b82f6', out: '#a855f7', left: '#f59e0b', right: '#ec4899' };
  const parts = [
    { label: 'trafione', v: T.hit, color: C.hit }, { label: 'do środka', v: T.in, color: C.in }, { label: 'poza tarczę', v: T.out, color: C.out },
    { label: 'w lewo', v: T.left, color: C.left }, { label: 'w prawo', v: T.right, color: C.right },
  ];
  html += uiBox(
    uiBig(p(T.hit, T.n), 'trafionych prób na double (' + T.hit + '/' + T.n + ' lotek z pozycją)') +
    '<div style="margin-top:8px">' + uiStack(parts, T.n) + '</div>' + uiLegend(parts, T.n) +
    doubleFrameSvg(heatSample(pos.map((a, i) => ({ tan: offs[i].tan, rad: offs[i].rad, color: C[cls(a)] })), HEAT_MAX_DOTS)) +
    '<div style="font-size:11px;color:#9ca3af">Wszystkie próby nałożone na jeden double obrócony na górę tarczy (↑ = poza tarczę, → = zgodnie z ruchem wskazówek) · ' + heatCaption(pos.length, true) + '.</div>' +
    '<div>Średnie przesunięcie: <b>' + heatArrows(mTan, mRad) + '</b> lotki ≤ 6 cm od celu</div>');

  // per double
  const by = {};
  for (const a of pos) (by[a.n] = by[a.n] || []).push(a);
  const rows = Object.keys(by).map(Number).filter((n) => by[n].length >= 3).sort((a, b) => by[b].length - by[a].length);
  const rowParts = (t) => [
    { label: 'trafione', v: t.hit, color: C.hit }, { label: 'do środka', v: t.in, color: C.in }, { label: 'poza tarczę', v: t.out, color: C.out },
    { label: 'w lewo', v: t.left, color: C.left }, { label: 'w prawo', v: t.right, color: C.right },
  ];
  html += '<div style="margin-top:8px;padding-top:8px;border-top:1px solid #333;font-size:12px;color:#9ca3af">Per double (min. 3 lotki z pozycją):</div>' +
    uiLegend(rowParts(T)) +
    '<table><tr><th>Pole</th><th>Traf.</th><th>Rozkład lotek</th></tr>' +
    rows.map((n) => {
      const t = tally(by[n]);
      return '<tr title="' + esc('D' + n + ' · ' + t.n + ' lotek z pozycją\nTrafione: ' + t.hit + ' (' + p(t.hit, t.n) + ')\nDo środka: ' + t.in + ' (' + p(t.in, t.n) + ')\nPoza tarczę: ' + t.out + ' (' + p(t.out, t.n) + ')\nW lewo: ' + t.left + ' · w prawo: ' + t.right) + '"><td>D' + n + '<small>' + t.n + ' lotek</small></td><td><b>' + p(t.hit, t.n) + '</b></td><td class="ads-wide">' + uiStack(rowParts(t), t.n) + '</td></tr>';
    }).join('') +
    '</table>';
  return html;
}

// ===== src/modules/randomcheckout.js =====
// ---------------------------------------------------------------------------
// modules/randomcheckout.js – Random Checkout: skuteczność per przedział checkoutu
//
// /stats: settings { low, high, target, outMode, maxRounds }; każdy leg ma własny cel
// (legStats[].stats[].target albo games[].settings.target). Leg udany = moja ostatnia tura kończy na 0.
// ---------------------------------------------------------------------------

registerModule({
  id: 'randomcheckout',
  name: 'Random Checkout',
  group: 'rc',
  variant: 'Random Checkout',
  dataVersion: 1,

  extract(s, idx) {
    const me = (s.players || [])[idx];
    if (!me) return null;
    const ls = [];
    for (const x of s.legStats || []) for (const y of x.stats || []) if (y.playerId === me.id) ls.push(y);
    const legs = [];
    for (const g of s.games || []) {
      if (!g.finishedAt) continue;
      const turns = (g.turns || []).filter((t) => t.playerId === me.id);
      const st = ls.find((y) => y.gameId === g.id);
      const target = (st && st.target) || (g.settings && g.settings.target) || null;
      if (!target) continue;
      const last = turns[turns.length - 1];
      legs.push({
        at: x01ShortAt(g.finishedAt), t: target,
        ok: !!(last && last.score === 0 && !last.busted),
        d: st ? st.dartsThrown : turns.reduce((a, t) => a + (t.throws || []).length, 0),
        co: st ? st.checkouts : 0, coHit: st ? st.checkoutsHit : 0,
      });
    }
    return legs.length ? { legs, low: s.settings && s.settings.low, high: s.settings && s.settings.high } : null;
  },

  render(matches, ctx) {
    const legs = [];
    for (const m of matches) for (const l of m.data.legs) legs.push(l);
    legs.sort((a, b) => new Date(a.at) - new Date(b.at));
    if (!legs.length) return 'Brak legów Random Checkout.';
    const ok = legs.filter((l) => l.ok);
    const rate = (a) => (a.length ? (a.filter((l) => l.ok).length / a.length) * 100 : null);
    const bucket = (t) => { const lo = Math.floor((t - 1) / 20) * 20 + 1; return lo + '–' + (lo + 19); };
    const by = {};
    for (const l of legs) (by[bucket(l.t)] = by[bucket(l.t)] || []).push(l);
    const keys = Object.keys(by).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    const sessions = x01Sessions(legs).map((se) => ({ at: se.at, v: rate(se.legs) }));
    const fails = {};
    for (const l of legs) if (!l.ok) fails[l.t] = (fails[l.t] || 0) + 1;
    const hardest = Object.keys(fails).sort((a, b) => fails[b] - fails[a]).slice(0, 5);
    const co = legs.reduce((a, l) => a + (l.co || 0), 0), coHit = legs.reduce((a, l) => a + (l.coHit || 0), 0);

    const rcChart = (w, h) => (sessions.length >= 2 ? lineChart(sessions.slice(-60).map((x) => ({ v: Math.round(x.v), at: x.at })), { roll: 5, best: 'max', width: w, height: h, fmtValue: (v) => v + '%', labels: { value: '% udanych w sesji', roll: 'średnia z 5', best: 'najlepsza' } }) : '');
    let html = ctx && ctx.wide ? uiCard('Random Checkout', 'rc',
      uiBig(pct(rate(legs)), 'udanych checkoutów (' + ok.length + '/' + legs.length + ' legów)') +
      '<div style="margin-top:6px">Ostatnie 20 legów: <b>' + pct(rate(legs.slice(-20))) + '</b> · Lotki na udany: <b>' + fx(mean(ok.map((l) => l.d))) + '</b></div>' +
      '<div>Skuteczność na double: <b>' + (co ? pct((coHit / co) * 100) : '–') + '</b> <span style="color:#9ca3af">(' + coHit + '/' + co + ')</span></div>') +
      (sessions.length >= 2 ? uiCard('% udanych w sesji', 'other', rcChart()) : '') : uiBox(
      uiBig(pct(rate(legs)), 'udanych checkoutów (' + ok.length + '/' + legs.length + ' legów)') +
      '<div style="margin-top:6px">Ostatnie 20 legów: <b>' + pct(rate(legs.slice(-20))) + '</b> · Lotki na udany: <b>' + fx(mean(ok.map((l) => l.d))) + '</b></div>' +
      '<div>Skuteczność na double: <b>' + (co ? pct((coHit / co) * 100) : '–') + '</b> <span style="color:#9ca3af">(' + coHit + '/' + co + ')</span></div>' +
      rcChart());
    html += '<div style="margin-top:8px;padding-top:8px;border-top:1px solid #333;font-size:12px;color:#9ca3af">Według wartości checkoutu:</div>' +
      '<table><tr><th>Checkout</th><th>Udane <small>udane/legi</small></th></tr>' +
      keys.map((k) => { const w = by[k].filter((l) => l.ok).length, n = by[k].length, okL = by[k].filter((l) => l.ok); return '<tr title="' + esc('Checkout ' + k + '\nUdane: ' + w + ' z ' + n + ' (' + pct(rate(by[k])) + ')' + (okL.length ? '\nLotki na udany: ' + fx(mean(okL.map((l) => l.d))) : '')) + '"><td>' + k + '</td><td><b>' + pct(rate(by[k])) + '</b>' + uiMeter(w / n) + '<small>' + w + '/' + n + '</small></td></tr>'; }).join('') + '</table>';
    if (hardest.length) html += '<div style="margin-top:6px;font-size:12px">Najczęściej nieudane: ' + hardest.map((t) => '<b>' + t + '</b> (' + fails[t] + '×)').join(', ') + '</div>';
    return html;
  },

  summary(matches, newIds) {
    const legs = [];
    for (const m of matches) if (newIds.indexOf(m.id) >= 0) for (const l of m.data.legs) legs.push(l);
    if (!legs.length) return null;
    return 'Udane: <b>' + legs.filter((l) => l.ok).length + '/' + legs.length + '</b> (' + legs.map((l) => (l.ok ? '✓' : '✗') + l.t).join(' ') + ')';
  },
});

// ===== src/modules/records.js =====
// ---------------------------------------------------------------------------
// modules/records.js – Rekordy: najlepsze wyniki w każdym trybie + liczby ogółem
//
// Nic nie pobiera i nie ma własnych danych w cache: czyta indeks meczów (wszystkie warianty) i gotowe
// dane innych modułów (x01profile, x01checkout, bobs27, bobs27doubles, randomcheckout).
// Rekordy X01 są osobno dla każdych ustawień (501 / 301…), sumy (180-tki, lotki) – ze wszystkich razem.
//
// Średnia lega: tylko WYGRANE legi (w przegranym nie ma rzutów na double do końca, więc krótki leg zawyżałby rekord).
// Średnia meczu i sesji: wszystkie moje legi; mecz urwany po kilku lotkach (< REC_MIN_DARTS i bez wygranego lega) odpada.
// Remis: rekordem zostaje wcześniejszy wynik.
// ---------------------------------------------------------------------------

const REC_MIN_DARTS = 15;

registerModule({
  id: 'records',
  name: 'Rekordy',
  group: 'rec',
  raw: true,
  index: true, // małe wpisy indeksu; reszta z cache modułów
  variants: null, // wszystkie

  async render(index, ctx) {
    const cache = await loadCache(accountId);
    const mm = (id) => { const m = modules.find((x) => x.id === id); return m ? moduleMatches(cache, m) : []; };
    const x01 = mm('x01profile');
    if (!index.length && !x01.length && !mm('bobs27').length) return 'Brak meczów.';
    // przełącznik 501 / 301 na samej górze: pasek w środku siatki zostawiałby dziury na pełnym ekranie
    const all = x01Flat(x01), g = all.length ? x01PickGroup(all, ctx) : null;
    return (g && /ads-opts/.test(g.html) ? g.html : '') + recOverall(index, all) + (g ? recX01(g, x01, mm('x01checkout'), ctx) : '') +
      recBobs(mm('bobs27'), mm('bobs27doubles')) + recCheckout(mm('randomcheckout')) + recModes(index);
  },
});

/** Najlepszy element listy wg val (null = pomiń); low = im mniej, tym lepiej. Przy remisie wcześniejszy. */
function recBest(list, val, low) {
  let best = null, bv = null;
  for (const x of list) {
    const v = val(x);
    if (v == null || isNaN(v)) continue;
    if (bv == null || (low ? v < bv : v > bv)) { best = x; bv = v; }
  }
  return best;
}

/** Czy z tych legów da się liczyć rekord średniej (nie urwany mecz z kilkoma lotkami). */
const recEnough = (legs) => legs.some((l) => l.won) || legs.reduce((a, l) => a + l.darts, 0) >= REC_MIN_DARTS;

const recNum = (n) => Math.round(n).toLocaleString('pl-PL');
const recRow = (label, note, value, at) => '<tr><td>' + esc(label) + (note ? '<small>' + esc(note) + '</small>' : '') + '</td><td><b>' + esc(value) + '</b></td><td>' + (at ? fmtDate(at) : '') + '</td></tr>';
/** Najważniejsze rekordy jako odznaki nad tabelą. */
const recMedal = (ic, label, value, note, at) => '<div class="ads-medal">' + icon(ic, 20) + '<b>' + esc(value) + '</b><span>' + esc(label) + '</span><small>' + esc(note) + (at ? '<br>' + fmtDate(at) : '') + '</small></div>';
/** Miejsce 1–3 w tabeli najlepszych: złoto, srebro, brąz; dalej zwykły numer. */
const recRank = (i) => '<span class="ads-rank' + (i < 3 ? ' r' + (i + 1) : '') + '">' + (i + 1) + '</span>';
const recTable = (rows) => '<table><tr><th>Rekord</th><th>Wynik</th><th>Data</th></tr>' + rows.join('') + '</table>';

/** Najdłuższa seria kolejnych elementów spełniających ok: { n, at } (at = koniec serii). */
function recStreak(list, ok) {
  let best = { n: 0, at: null }, run = 0;
  for (const x of list) { run = ok(x) ? run + 1 : 0; if (run > best.n) best = { n: run, at: x.at }; }
  return best;
}

function recOverall(index, legs) {
  if (!index.length) return '';
  const sum = (k) => legs.reduce((a, l) => a + (l[k] || 0), 0);
  const days = {}; // data lokalna → { at, noon, darts }
  let darts = 0, ms = 0;
  for (const m of index) {
    const d = new Date(m.finishedAt), k = d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
    const day = days[k] || (days[k] = { at: m.finishedAt, noon: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime(), darts: 0 });
    day.darts += m.darts || 0; darts += m.darts || 0;
    if (m.createdAt) ms += Math.max(0, new Date(m.finishedAt) - new Date(m.createdAt));
  }
  const dl = Object.values(days).sort((a, b) => a.noon - b.noon);
  dl.forEach((d, i) => { d.next = i > 0 && Math.round((d.noon - dl[i - 1].noon) / 86400000) === 1; });
  let run = 0, streak = 0;
  for (const d of dl) { run = d.next ? run + 1 : 1; streak = Math.max(streak, run); }
  const top = recBest(dl, (d) => d.darts || null);
  const p = syncProgress(new Map(index.map((m) => [m.id, m])));

  return uiCard('Ogółem', 'rec',
    uiBig(recNum(sum('t180')), '180-tki rzucone w X01') +
    '<div>140+: <b>' + recNum(sum('t140')) + '</b> w tym 180 · 100+: <b>' + recNum(sum('t100')) + '</b> w tym 140+ i 180 · Wygrane legi X01: <b>' + recNum(legs.filter((l) => l.won).length) + '</b> z ' + recNum(legs.length) + '</div>' +
    '<div>Mecze: <b>' + recNum(index.length) + '</b> · Lotki: <b>' + recNum(darts) + '</b> · Czas gry: <b>' + recNum(ms / 3600000) + ' h</b></div>' +
    '<div>Dni z grą: <b>' + recNum(dl.length) + '</b> · Dni z rzędu: <b>' + streak + '</b> najdłuższa seria' + (top ? ' · Lotki w jeden dzień: <b>' + recNum(top.darts) + '</b> ' + fmtDate(top.at) : '') + '</div>' +
    (p.pending ? '<div style="color:#fbbf24;font-size:12px">Historia nie jest jeszcze cała: do pobrania ' + p.pending + ' meczów. Rekordy mogą się zmienić.</div>' : ''));
}

/** Liczba meczów i lotek w każdym trybie; tryby bez modułu (np. Cricket, ATC) mają samą liczbę meczów. */
function recModes(index) {
  if (!index.length) return '';
  const by = {};
  for (const m of index) { const v = by[m.variant] || (by[m.variant] = { n: 0, darts: 0 }); v.n++; v.darts += m.darts || 0; }
  return uiCard('Mecze według trybu', 'act', '<table><tr><th>Tryb</th><th>Mecze</th><th>Lotki</th></tr>' +
      Object.keys(by).sort((a, b) => by[b].n - by[a].n).map((k) => '<tr><td>' + esc(k) + '</td><td><b>' + recNum(by[k].n) + '</b></td><td>' + (by[k].darts ? recNum(by[k].darts) : '–') + '</td></tr>').join('') + '</table>', 'ads-later');
}

function recX01(g, profile, checkout, ctx) {
  const legs = g.legs, won = legs.filter((l) => l.won && l.darts);
  const ms = profile.filter((m) => m.data.key === g.key).map((m) => {
    const ls = m.data.legs;
    return { at: m.finishedAt, avg: x01Avg(ls), n: ls.length, w: ls.filter((l) => l.won).length, enough: recEnough(ls), t180: ls.reduce((a, l) => a + (l.t180 || 0), 0) };
  });
  const full = ms.filter((m) => m.avg != null && m.enough);
  const legAvg = (l) => (l.pts / l.darts) * 3;

  const bestM = recBest(full, (m) => m.avg);
  const bestL = recBest(won, legAvg);
  const short = recBest(won, (l) => l.darts, true);
  const f9 = recBest(legs, (l) => (l.f9d === 9 ? l.f9 / 3 : null));
  const hi = recBest(legs, (l) => l.hi || null);
  const co = recBest(x01Flat(checkout).filter((l) => l.key === g.key && l.fin), (l) => l.finPts);
  const sess = recBest(x01Sessions(legs).filter((s) => recEnough(s.legs)).map((s) => ({ at: s.at, n: s.legs.length, avg: x01Avg(s.legs) })), (s) => s.avg);
  const m180 = recBest(ms, (m) => m.t180 || null);

  const medals = [], rows = [];
  if (bestM) medals.push(recMedal('rec', 'Najlepsza średnia w meczu', fx(bestM.avg), 'legi ' + bestM.w + '/' + bestM.n, bestM.at));
  if (bestL) medals.push(recMedal('x01', 'Najlepsza średnia w legu', fx(legAvg(bestL)), bestL.darts + ' lotek', bestL.at));
  if (co) medals.push(recMedal('rc', 'Najwyższy checkout', String(co.finPts), 'na ' + co.fin, co.at));
  if (sess) rows.push(recRow('Najlepsza średnia sesji', sess.n + ' legów', fx(sess.avg), sess.at));
  if (f9) rows.push(recRow('Najlepsze first 9', 'średnia z 9 pierwszych lotek lega', fx(f9.f9 / 3), f9.at));
  if (short) rows.push(recRow('Najkrótszy wygrany leg', '', short.darts + ' lotek', short.at));
  if (hi) rows.push(recRow('Najwyższa tura', '', String(hi.hi), hi.at));
  if (m180) rows.push(recRow('Najwięcej 180 w meczu', '', String(m180.t180), m180.at));

  const n = ctx.wide ? 10 : 5;
  const topM = full.slice().sort((a, b) => b.avg - a.avg).slice(0, n);
  const topL = won.slice().sort((a, b) => legAvg(b) - legAvg(a)).slice(0, n);
  return uiCard('X01 · ' + g.key, 'x01', (medals.length ? '<div class="ads-medals">' + medals.join('') + '</div>' : '') + (rows.length ? recTable(rows) : '')) +
    (topM.length > 1 ? uiCard('Najlepsze mecze X01', 'x01', '<table><tr><th>Data</th><th>Legi</th><th>Średnia</th></tr>' +
      topM.map((m, i) => '<tr><td>' + recRank(i) + fmtDate(m.at) + '</td><td>' + m.w + '/' + m.n + '</td><td><b>' + fx(m.avg) + '</b></td></tr>').join('') + '</table>', 'ads-later') : '') +
    (topL.length > 1 ? uiCard('Najlepsze wygrane legi X01', 'x01', '<table><tr><th>Data</th><th>Lotki</th><th>Średnia</th></tr>' +
      topL.map((l, i) => '<tr><td>' + recRank(i) + fmtDate(l.at) + '</td><td>' + l.darts + '</td><td><b>' + fx(legAvg(l)) + '</b></td></tr>').join('') + '</table>', 'ads-later') : '');
}

/** Bob's 27: wynik końcowy lega (ten sam co w zakładce Bob's 27), osobno dla każdego ustawienia order · mode. */
function recBobs(matches, doubles) {
  const legs = [];
  for (const m of matches) for (const l of m.data.legs) if (typeof l.score === 'number') legs.push(l);
  if (!legs.length) return '';
  legs.sort((a, b) => new Date(a.at) - new Date(b.at));
  const by = {};
  for (const l of legs) { const k = (l.order || '?') + ' · ' + (l.mode || '?'); (by[k] = by[k] || []).push(l); }
  const rows = Object.keys(by).sort((a, b) => by[b].length - by[a].length).map((k) => {
    const b = recBest(by[k], (l) => l.score);
    return recRow('Najlepszy wynik', k, String(b.score), b.at);
  });
  const dl = [];
  for (const m of doubles) for (const l of m.data.legs) dl.push({ at: l.at, hits: l.r.reduce((a, x) => a + x[1], 0), fields: l.r.filter((x) => x[1]).length, n: l.r.length });
  dl.sort((a, b) => new Date(a.at) - new Date(b.at));
  const hits = recBest(dl, (l) => l.hits || null), fields = recBest(dl, (l) => l.fields || null);
  if (hits) rows.push(recRow('Najwięcej trafionych doubli', 'lotki w jednym legu', String(hits.hits), hits.at));
  if (fields) rows.push(recRow('Najwięcej zaliczonych pól', 'z ' + fields.n + ' w legu', String(fields.fields), fields.at));
  return uiCard("Bob's 27", 'bobs', recTable(rows), 'ads-later');
}

function recCheckout(matches) {
  const legs = [];
  for (const m of matches) for (const l of m.data.legs) legs.push(l);
  if (!legs.length) return '';
  legs.sort((a, b) => new Date(a.at) - new Date(b.at));
  const ok = legs.filter((l) => l.ok);
  const hi = recBest(ok, (l) => l.t);
  const st = recStreak(legs, (l) => l.ok);
  const rows = [];
  if (hi) rows.push(recRow('Najwyższy checkout', 'w ' + hi.d + ' lotkach', String(hi.t), hi.at));
  if (st.n) rows.push(recRow('Udane z rzędu', 'najdłuższa seria', String(st.n), st.at));
  rows.push(recRow('Udane checkouty', 'z ' + legs.length + ' legów', String(ok.length), null));
  return uiCard('Random Checkout', 'rc', recTable(rows), 'ads-later');
}

// ===== src/modules/activity.js =====
// ---------------------------------------------------------------------------
// modules/activity.js – kalendarz treningów (wszystkie warianty)
//
// Lotki = moje rzuty (policzone w indeksie magazynu); mecze bez szczegółów liczą się jako
// dzień gry, ale bez lotek. Czas gry = createdAt → finishedAt meczu.
// ---------------------------------------------------------------------------

registerModule({
  id: 'activity',
  name: 'Aktywność',
  group: 'act',
  raw: true,
  index: true, // małe wpisy indeksu zamiast całych meczów
  variants: null, // wszystkie

  render(raws, ctx) {
    const wide = !!(ctx && ctx.wide);
    if (!raws.length) return 'Brak meczów.';
    const dayKey = (d) => { const x = new Date(d); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
    const days = {}; // key -> { darts, matches, ms }
    for (const s of raws) {
      const k = dayKey(s.finishedAt);
      const d = days[k] || (days[k] = { darts: 0, matches: 0, ms: 0 });
      d.matches++;
      d.darts += s.darts || 0;
      if (s.createdAt) d.ms += Math.max(0, new Date(s.finishedAt) - new Date(s.createdAt));
    }

    // serie dni z rzędu
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const keyOf = (offset) => { const x = new Date(today); x.setDate(x.getDate() - offset); return dayKey(x); };
    let cur = 0;
    for (let i = days[keyOf(0)] ? 0 : 1; days[keyOf(i)]; i++) cur++;
    const sorted = Object.keys(days).sort();
    let best = 0, run = 0, prev = null;
    for (const k of sorted) {
      const t = new Date(k + 'T00:00:00');
      run = prev && (t - prev) / 86400000 < 1.5 ? run + 1 : 1;
      best = Math.max(best, run); prev = t;
    }

    // tydzień bieżący vs poprzedni (od poniedziałku)
    const dow = (today.getDay() + 6) % 7;
    // dni [from, to] wstecz od dzisiaj
    const span = (from, to) => { let darts = 0, matches = 0, ms = 0, n = 0; for (let i = from; i <= to; i++) { const d = days[keyOf(i)]; if (d) { darts += d.darts; matches += d.matches; ms += d.ms; n++; } } return { darts, matches, ms, n }; };
    const curW = span(0, dow);              // od poniedziałku do dziś
    const prevW = span(dow + 1, dow + 7);   // cały poprzedni tydzień
    const hrs = (ms) => (ms / 3600000).toFixed(1).replace('.', ',') + ' h';

    // kalendarz 25 tygodni (kolumny = tygodnie, wiersze = pn–nd)
    const weeks = wide ? 53 : 25, cell = 10, gap = 2; // pełny ekran: cały rok
    const maxD = Math.max(1, ...Object.values(days).map((d) => d.darts));
    const col = (d) => (!d ? '#1f2937' : !d.darts ? '#334155' : ['#14532d', '#166534', '#15803d', '#22c55e'][Math.min(3, Math.floor((d.darts / maxD) * 4))]);
    const startOffset = dow + (weeks - 1) * 7; // poniedziałek sprzed 24 tygodni
    let svg = '<svg width="' + (weeks * (cell + gap) + 18) + '" height="' + (7 * (cell + gap) + 14) + '" style="display:block;margin:8px 0;font:9px system-ui">';
    ['pn', '', 'śr', '', 'pt', '', 'nd'].forEach((l, i) => { if (l) svg += '<text x="0" y="' + (i * (cell + gap) + 9) + '" fill="#9ca3af">' + l + '</text>'; });
    for (let w = 0; w < weeks; w++) for (let r = 0; r < 7; r++) {
      const off = startOffset - (w * 7 + r);
      if (off < 0) continue;
      const k = keyOf(off), d = days[k];
      svg += '<rect x="' + (18 + w * (cell + gap)) + '" y="' + (r * (cell + gap)) + '" width="' + cell + '" height="' + cell + '" rx="2" fill="' + col(d) + '"><title>' + k + (d ? ': ' + d.darts + ' lotek, ' + d.matches + ' meczów' : ': brak') + '</title></rect>';
      if (r === 0 && new Date(k).getDate() <= 7) svg += '<text x="' + (18 + w * (cell + gap)) + '" y="' + (7 * (cell + gap) + 10) + '" fill="#9ca3af">' + new Date(k).toLocaleDateString('pl-PL', { month: 'short' }) + '</text>';
    }
    svg += '</svg>';

    const totalDarts = Object.values(days).reduce((a, d) => a + d.darts, 0);
    const cal = svg + '<div style="font-size:11px;color:#9ca3af">Kolor = liczba lotek w dniu (najedź na kratkę). Razem: ' + sorted.length + ' dni, ' + raws.length + ' meczów, ' + totalDarts + ' lotek.</div>';
    return uiBox(
      uiBig(cur + (cur === 1 ? ' dzień' : ' dni'), 'obecna seria dni z grą (najdłuższa: ' + best + ')', cur ? '#22c55e' : '#9ca3af') +
      '<table style="margin-top:6px"><tr><th></th><th>Ten tydzień</th><th>Poprzedni</th></tr>' +
      '<tr><td>Dni z grą</td><td><b>' + curW.n + '</b></td><td>' + prevW.n + '</td></tr>' +
      '<tr><td>Mecze</td><td><b>' + curW.matches + '</b></td><td>' + prevW.matches + '</td></tr>' +
      '<tr><td>Lotki</td><td><b>' + curW.darts + '</b></td><td>' + prevW.darts + '</td></tr>' +
      '<tr><td>Czas gry</td><td><b>' + hrs(curW.ms) + '</b></td><td>' + hrs(prevW.ms) + '</td></tr></table>' + (wide ? '' : cal)) +
      (wide ? uiCard('Ostatnie 12 miesięcy', 'act', cal, 'ads-span2') + activityWhen(raws) + activityWeeks(days, keyOf, dow) : '');
  },
});

/** Pełny ekran: kiedy grasz – lotki wg dnia tygodnia i pory dnia (z indeksu, bez API). */
function activityWhen(raws) {
  const dow = [0, 0, 0, 0, 0, 0, 0], hr = [0, 0, 0, 0, 0, 0];
  for (const s of raws) { const d = new Date(s.finishedAt), v = s.darts || 0; dow[(d.getDay() + 6) % 7] += v; hr[Math.floor(d.getHours() / 4)] += v; }
  const bars = (vals, labels) => {
    const max = Math.max(1, ...vals), top = vals.indexOf(Math.max(...vals));
    return '<div style="display:flex;align-items:flex-end;gap:6px;height:110px;margin:8px 0 4px">' + vals.map((v, i) =>
      '<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;height:100%;justify-content:flex-end" title="' + labels[i] + ': ' + v + ' lotek">' +
      '<span style="font-size:10px;color:#94a3b8">' + (v ? Math.round((v / vals.reduce((a, b) => a + b, 0)) * 100) + '%' : '') + '</span>' +
      '<span style="display:block;width:100%;max-width:34px;border-radius:5px 5px 2px 2px;background:' + (i === top ? '#22c55e' : '#3b82f6') + ';height:' + Math.max(2, (v / max) * 80) + 'px"></span>' +
      '<span style="font-size:11px;color:#94a3b8">' + labels[i] + '</span></div>').join('') + '</div>';
  };
  return uiCard('Kiedy grasz', 'calc', '<div style="font-size:12px;color:#9ca3af">Lotki wg dnia tygodnia</div>' + bars(dow, ['pn', 'wt', 'śr', 'cz', 'pt', 'so', 'nd']) +
    '<div style="font-size:12px;color:#9ca3af;margin-top:10px">Lotki wg pory dnia</div>' + bars(hr, ['0–4', '4–8', '8–12', '12–16', '16–20', '20–24']));
}

/** Pełny ekran: lotki i dni gry w ostatnich 12 tygodniach (od poniedziałku). */
function activityWeeks(days, keyOf, dow) {
  const W = [];
  for (let w = 11; w >= 0; w--) {
    let darts = 0, n = 0;
    for (let i = 0; i < 7; i++) { const d = days[keyOf(dow + w * 7 - i)]; if (d && dow + w * 7 - i >= 0) { darts += d.darts; n++; } }
    W.push({ darts, n, label: keyOf(dow + w * 7).slice(5).split('-').reverse().join('.') });
  }
  const max = Math.max(1, ...W.map((x) => x.darts));
  return uiCard('Ostatnie 12 tygodni', 'other', '<div style="display:flex;align-items:flex-end;gap:6px;height:170px;margin-top:8px">' + W.map((x, i) =>
    '<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;height:100%;justify-content:flex-end" title="tydzień od ' + x.label + ': ' + x.darts + ' lotek, ' + x.n + ' dni">' +
    '<span style="font-size:10px;color:#94a3b8">' + (x.darts || '') + '</span>' +
    '<span style="display:block;width:100%;max-width:40px;border-radius:5px 5px 2px 2px;background:' + (i === W.length - 1 ? '#22c55e' : '#3b82f6') + ';height:' + Math.max(2, (x.darts / max) * 120) + 'px"></span>' +
    '<span style="font-size:10px;color:#94a3b8">' + x.label + '</span><span style="font-size:10px;color:#64748b">' + x.n + ' d.</span></div>').join('') + '</div>' +
    '<div style="font-size:11px;color:#9ca3af;margin-top:6px">Słupek = lotki w tygodniu (od poniedziałku), pod spodem dni z grą. Zielony = bieżący tydzień.</div>', 'ads-span2');
}

// ===== src/modules/coach-kb.js =====
// ---------------------------------------------------------------------------
// modules/coach-kb.js – baza wiedzy trenera (same dane, nic nie rejestruje)
//
// Używa jej moduł coach.js: wybiera ćwiczenia i wskazówki pasujące do słabych stron gracza
// (losowanie z ziarnem dnia, więc ekran zmienia się codziennie).
//
// COACH_DRILLS[]:  { id, name, area[1–2], avg[min,max], min (minuty), how, goal, app|null, needs[] }
//   Placeholdery w how/goal/app (engine je podstawia; ćwiczenie pomijane, gdy brak wartości):
//   {D} najsłabszy double, {D2} drugi najsłabszy, {Dfav} najczęstszy double kończący,
//   {T} pole punktowania (T20/T19), {avg} obecna średnia, {bot} poziom bota, {rc} przedział Random Checkout.
//   needs[] = dokładnie te placeholdery, których używa ćwiczenie.
// COACH_TIPS[]:    { id, area[], text } – bez placeholderów.
// COACH_BENCH[]:   orientacyjne normy amatorów wg dolnej granicy średniej (501, double-out):
//   co (CO% = trafione / lotki w double), t100 (tury 100+ na leg), dartsLeg (lotki na wygrany leg),
//   bobs (wynik Bob's 27, Allow Negative; z modelu: trafienie double ≈ CO%). Wartości szacunkowe, nie pomiar.
// COACH_CHECKOUTS: { pozostało: 'droga' } – double-out, ostatnia lotka zawsze Dn albo DB.
// COACH_OPENERS[]: krótkie hasła na start ekranu.
// Obszary: scoring, doubles, checkout, consistency, stamina, warmup, routine, variety, bobs, mental, technique.
// ---------------------------------------------------------------------------

const COACH_DRILLS = [
  // --- double ---
  {
    id: 'dr-doubles-atc',
    name: 'Dookoła tarczy na doublach',
    area: ['doubles'],
    avg: [0, 200],
    min: 15,
    how: 'Rzucaj kolejno w D1, D2 … D20, na końcu w bulla. Na następne pole przechodzisz dopiero po trafieniu.',
    goal: 'Policz lotki na całą rundę i próbuj zejść poniżej poprzedniego wyniku.',
    app: 'Around the Clock – tylko double',
    needs: [],
  },
  {
    id: 'dr-doubles-weak30',
    name: '30 lotek w najsłabszy double',
    area: ['doubles'],
    avg: [0, 200],
    min: 10,
    how: '10 serii po 3 lotki w {D}. Po każdej serii wyjmij lotki i zrób pełną rutynę, jak w meczu – bez rzucania „seriami z automatu”.',
    goal: 'Zapisz trafienia na 30 lotek w {D}; za tydzień powtórz i porównaj.',
    app: null,
    needs: ['D'],
  },
  {
    id: 'dr-doubles-pair',
    name: 'Dwa słabe doubly na zmianę',
    area: ['doubles'],
    avg: [0, 200],
    min: 10,
    how: 'Na zmianę po 3 lotki w {D} i {D2}, razem 8 serii. Zmiana celu co serię wymusza celowanie od nowa, jak w meczu.',
    goal: 'Licz trafienia osobno dla {D} i {D2} – sprawdź, który poprawia się szybciej.',
    app: null,
    needs: ['D', 'D2'],
  },
  {
    id: 'dr-doubles-anchor',
    name: 'Kotwica na ulubionym doublu',
    area: ['doubles', 'mental'],
    avg: [0, 200],
    min: 10,
    how: '9 lotek w {Dfav} na złapanie pewności, potem 9 w {D}, na koniec znów 3 w {Dfav}. Przenosisz dobre czucie na słabe pole.',
    goal: 'Porównaj trafienia w {D} z {Dfav}; różnica ma maleć z tygodnia na tydzień.',
    app: null,
    needs: ['Dfav', 'D'],
  },
  {
    id: 'dr-doubles-three-in-row',
    name: 'Trzy serie z rzędu',
    area: ['doubles', 'mental'],
    avg: [35, 200],
    min: 10,
    how: 'Musisz trafić {D} w trzech kolejnych seriach (min. raz na 3 lotki). Seria bez trafienia zeruje licznik.',
    goal: 'Zapisz, ile serii zajęło zaliczenie, i próbuj to pobić.',
    app: null,
    needs: ['D'],
  },
  {
    id: 'dr-doubles-one-dart',
    name: 'Jedna lotka na double',
    area: ['doubles'],
    avg: [30, 200],
    min: 10,
    how: 'Rzucasz jedną lotką, wyjmujesz ją i zaczynasz rutynę od nowa. Cele na zmianę: D16, D20, D8 i {D}.',
    goal: '30 pojedynczych lotek, licz procent – to najbliższe meczowej „ostatniej lotce”.',
    app: null,
    needs: ['D'],
  },
  {
    id: 'dr-doubles-halving',
    name: 'Z 32 w dół',
    area: ['doubles', 'checkout'],
    avg: [30, 200],
    min: 10,
    how: 'Zostaw sobie 32 i graj jak w meczu: single 16 zostawia 16 (D8), single 8 zostawia 8 (D4) itd. Pudło poza pole – zostajesz.',
    goal: 'Średnia liczba lotek do zamknięcia z 10 prób; poniżej 6 to dobry wynik.',
    app: null,
    needs: [],
  },
  {
    id: 'dr-doubles-small',
    name: 'Małe reszty bez busta',
    area: ['doubles', 'checkout'],
    avg: [0, 60],
    min: 10,
    how: 'Losowe reszty do 40. Uczysz się, gdzie celować, by pudło w single zostawiło parzystą resztę, a nie busta.',
    goal: 'Skuteczność na 20 checkoutach; zero bustów to cel równie ważny jak trafienia.',
    app: 'Random Checkout 2–40',
    needs: [],
  },

  // --- Bob's 27 ---
  {
    id: 'dr-bobs-standard',
    name: 'Bob\'s 27 – runda kontrolna',
    area: ['bobs', 'doubles'],
    avg: [0, 200],
    min: 15,
    how: '3 lotki w każdy double od D1 do D20 i w bulla. Trafienie dodaje wartość doubla, trzy pudła ją odejmują.',
    goal: 'Porównaj wynik ze średnią z ostatnich 5 rund – liczy się trend, nie jedna runda.',
    app: 'Bob\'s 27',
    needs: [],
  },
  {
    id: 'dr-bobs-reverse',
    name: 'Bob\'s 27 od tyłu',
    area: ['bobs', 'mental'],
    avg: [40, 200],
    min: 15,
    how: 'Kolejność od D20 w dół. Wysokie doubly na starcie, gdy pudło kosztuje dużo – uczysz się spokoju pod stratą.',
    goal: 'Porównaj z kolejnością 1–20; różnica ponad 50 pkt znaczy, że start Cię spina.',
    app: 'Bob\'s 27, kolejność 20-1',
    needs: [],
  },
  {
    id: 'dr-bobs-survive',
    name: 'Bob\'s 27 – przetrwaj',
    area: ['bobs', 'mental'],
    avg: [45, 200],
    min: 15,
    how: 'Tryb bez ujemnego wyniku: zejście do zera kończy grę. Każdy double grasz o „życie”, więc presja jest prawdziwa.',
    goal: 'Najpierw dojdź do D10, potem do D20, w końcu do bulla bez odpadnięcia.',
    app: 'Bob\'s 27, tryb Normal',
    needs: [],
  },
  {
    id: 'dr-bobs-halfway',
    name: 'Bob\'s 27 z kontrolą w połowie',
    area: ['bobs', 'consistency'],
    avg: [30, 200],
    min: 15,
    how: 'Zwykła runda, ale po D10 zanotuj wynik. Druga połowa tarczy wybacza mniej, bo pudła kosztują więcej.',
    goal: 'Wynik po D10 nie niższy niż 27 – wtedy cała runda zwykle kończy się na plusie.',
    app: 'Bob\'s 27',
    needs: [],
  },

  // --- checkout ---
  {
    id: 'dr-rc-weak',
    name: 'Random Checkout w słabym przedziale',
    area: ['checkout'],
    avg: [0, 200],
    min: 15,
    how: 'Losowe zamknięcia z przedziału {rc}. Przed każdą turą powiedz w myślach całą drogę, dopiero potem rzucaj.',
    goal: 'Skuteczność na 20 próbach w {rc}; powtórz za tydzień i porównaj.',
    app: 'Random Checkout {rc}',
    needs: ['rc'],
  },
  {
    id: 'dr-rc-41-60',
    name: 'Single i double',
    area: ['checkout'],
    avg: [0, 55],
    min: 10,
    how: 'Reszty 41–60 zamykasz singlem i doublem. Nie rzucaj tu w treble – single ustawiający jest pewniejszy.',
    goal: 'Policz zamknięcia na 20 prób; cel to więcej niż połowa w 2 turach.',
    app: 'Random Checkout 41–60',
    needs: [],
  },
  {
    id: 'dr-rc-61-100',
    name: 'Zamknięcia 61–100',
    area: ['checkout'],
    avg: [40, 200],
    min: 15,
    how: 'Treble plus double albo bezpieczna ustawka na dwie tury. Ważne: po pudle w treble wiedz od razu, co dalej.',
    goal: 'Skuteczność na 20 próbach; zapisuj osobno zamknięcia w pierwszej turze.',
    app: 'Random Checkout 61–100',
    needs: [],
  },
  {
    id: 'dr-rc-101-130',
    name: 'Zamknięcia 101–130',
    area: ['checkout', 'scoring'],
    avg: [55, 200],
    min: 15,
    how: 'Trzylotkowe drogi i ustawki. Jeśli pierwsza lotka chybi, druga ma zostawić Ci double na następną turę.',
    goal: 'Policz, w ilu próbach na 20 kończysz w maks. 2 turach.',
    app: 'Random Checkout 101–130',
    needs: [],
  },
  {
    id: 'dr-rc-big',
    name: 'Duże zamknięcia 131–170',
    area: ['checkout', 'scoring'],
    avg: [70, 200],
    min: 15,
    how: 'Pierwsze dwie lotki w treble, trzecia w double albo bulla. Uczysz się też, jak zostawić dobrą resztę po pudle.',
    goal: 'Ile razy na 20 kończysz w 2 turach; nawet 3–4 to przyzwoity wynik.',
    app: 'Random Checkout 131–170',
    needs: [],
  },
  {
    id: 'dr-121-ladder',
    name: 'Drabinka 121',
    area: ['checkout', 'mental'],
    avg: [55, 200],
    min: 15,
    how: 'Masz 9 lotek na zamknięcie 121. Udało się – następny cel 122. Nie – wracasz do 121.',
    goal: 'Najwyższa osiągnięta liczba w 15 minut; zapisz i pobijaj.',
    app: null,
    needs: [],
  },
  {
    id: 'dr-61-ladder',
    name: 'Drabinka od 61',
    area: ['checkout'],
    avg: [25, 60],
    min: 15,
    how: 'Masz 6 lotek na zamknięcie 61. Udało się – cel rośnie o 1. Nie – cofasz się o 1 (nie niżej niż 61).',
    goal: 'Najwyższa osiągnięta liczba w 15 minut.',
    app: null,
    needs: [],
  },
  {
    id: 'dr-setup-leave',
    name: 'Ustawka na 32 lub 40',
    area: ['checkout'],
    avg: [40, 200],
    min: 10,
    how: 'Zaczynasz od reszt 90–130 i jedną turą masz zostawić 32, 40 albo 36. Nie kończysz – tylko ustawiasz.',
    goal: 'W ilu z 15 tur zostawiasz dobry double; cel: ponad połowa.',
    app: null,
    needs: [],
  },
  {
    id: 'dr-setup-fav',
    name: 'Zawsze na ulubiony double',
    area: ['checkout', 'doubles'],
    avg: [35, 200],
    min: 20,
    how: 'X01 z botem: gdy reszta spadnie poniżej 100, każda ustawka ma prowadzić na {Dfav}. Pilnuj drogi, nawet kosztem punktów.',
    goal: 'Policz, ile razy na 5 legów faktycznie stanąłeś na {Dfav}.',
    app: 'X01 501 z botem {bot}',
    needs: ['Dfav', 'bot'],
  },
  {
    id: 'dr-route-quiz',
    name: 'Quiz dróg zamknięcia',
    area: ['checkout'],
    avg: [30, 200],
    min: 5,
    how: 'Bez rzucania: losuj liczby 41–170 i w 3 sekundy podaj drogę oraz plan B po pudle pierwszej lotki.',
    goal: 'Ile z 20 liczb rozwiązujesz bez wahania; sprawdzaj z tabelą.',
    app: null,
    needs: [],
  },

  // --- scoring ---
  {
    id: 'dr-scoring-9',
    name: '9 lotek w pole punktowania',
    area: ['scoring'],
    avg: [30, 200],
    min: 15,
    how: '10 serii po 9 lotek (3 tury) w {T}. Liczysz punkty każdej serii, między seriami krótka przerwa.',
    goal: 'Suma serii ÷ 3 = średnia na turę; cel: {avg} + 5.',
    app: null,
    needs: ['T', 'avg'],
  },
  {
    id: 'dr-scoring-tons',
    name: 'Polowanie na 100+',
    area: ['scoring'],
    avg: [45, 200],
    min: 15,
    how: '20 tur w {T}. Każda tura z pełną rutyną, bez pośpiechu między lotkami.',
    goal: 'Policz tury 100+ na 20; cel: o 1–2 więcej niż ostatnim razem.',
    app: null,
    needs: ['T'],
  },
  {
    id: 'dr-scoring-segment',
    name: 'Cały segment 20',
    area: ['scoring', 'technique'],
    avg: [0, 45],
    min: 10,
    how: 'Celujesz w T20, ale liczysz tylko, czy lotka została w segmencie 20 (single, double, treble). Średnia {avg} rośnie od trzymania się segmentu.',
    goal: 'Lotki w segmencie 20 na 60 rzuconych; 40+ to solidny poziom.',
    app: null,
    needs: ['avg'],
  },
  {
    id: 'dr-scoring-switch',
    name: 'Przełącznik T20/T19',
    area: ['scoring'],
    avg: [45, 200],
    min: 10,
    how: 'Rzucasz w T20; gdy dwie lotki zasłonią treble, trzecią od razu w T19. Decyzja ma być automatyczna, bez zastanawiania.',
    goal: '20 tur; licz, ile razy przełączenie dało 40+ z ostatniej lotki.',
    app: null,
    needs: [],
  },
  {
    id: 'dr-scoring-first9',
    name: 'Mocny start legu',
    area: ['scoring', 'warmup'],
    avg: [30, 200],
    min: 10,
    how: 'Zaczynasz 501 i grasz tylko 3 tury, potem nowy leg. 10 powtórzeń.',
    goal: 'Średnia z pierwszych 9 lotek (suma ÷ 3) ma być wyższa niż Twoje {avg}.',
    app: 'X01 501 solo',
    needs: ['avg'],
  },
  {
    id: 'dr-scoring-shanghai',
    name: 'Shanghai',
    area: ['scoring', 'variety'],
    avg: [0, 200],
    min: 10,
    how: 'Runda za rundą celujesz w kolejne liczby; single, double i treble tej samej liczby w jednej turze kończy grę.',
    goal: 'Średni wynik z 3 gier – śledź go co tydzień.',
    app: 'Shanghai',
    needs: [],
  },
  {
    id: 'dr-scoring-trebles-tour',
    name: 'Wycieczka po treblach',
    area: ['scoring', 'variety'],
    avg: [50, 200],
    min: 15,
    how: 'Po 9 lotek w T20, T19, T18 i T17. Rzadziej trenowane treble przydają się w grze Cricket i przy ustawkach.',
    goal: 'Trafienia w treble na każdym polu; najsłabsze dostaje dodatkowe 9 lotek.',
    app: null,
    needs: [],
  },
  {
    id: 'dr-scoring-solo-501',
    name: 'Solo 501 na liczbę lotek',
    area: ['scoring', 'consistency'],
    avg: [0, 200],
    min: 20,
    how: '5 legów 501 bez rywala. Bez presji bota widzisz czystą formę rzutu.',
    goal: 'Średnia lotek na leg z 5 legów; próbuj ją obniżyć o 3 w ciągu miesiąca.',
    app: 'X01 501 solo',
    needs: [],
  },

  // --- równość ---
  {
    id: 'dr-cons-bot-series',
    name: 'Seria równych legów',
    area: ['consistency'],
    avg: [0, 200],
    min: 25,
    how: '5 legów 501 z botem {bot}. Zapisz lotki w każdym legu; ważniejsza od rekordu jest różnica najlepszy–najgorszy.',
    goal: 'Rozrzut (najgorszy minus najlepszy leg) poniżej 12 lotek.',
    app: 'X01 501 z botem {bot}',
    needs: ['bot'],
  },
  {
    id: 'dr-cons-floor',
    name: 'Podłoga 41',
    area: ['consistency', 'scoring'],
    avg: [55, 200],
    min: 15,
    how: '20 tur w {T}. Nie gonisz maksa – liczysz tylko tury poniżej 41, bo to one psują średnią.',
    goal: 'Mniej niż 4 tury poniżej 41 na 20.',
    app: null,
    needs: ['T'],
  },
  {
    id: 'dr-cons-routine',
    name: 'Ta sama rutyna 30 razy',
    area: ['consistency', 'technique'],
    avg: [0, 200],
    min: 15,
    how: '30 tur w {T}. Oceniasz tylko rutynę: stopa, oddech, wzrok na celu, równy rytm 3 lotek. Wynik punktowy ignorujesz.',
    goal: 'Ile tur na 30 było wykonanych dokładnie według rutyny (0/1).',
    app: null,
    needs: ['T'],
  },

  // --- wytrzymałość ---
  {
    id: 'dr-stamina-block',
    name: 'Długi blok z kontrolą',
    area: ['stamina'],
    avg: [0, 200],
    min: 30,
    how: '9 legów 501 z botem {bot} bez dłuższych przerw. Zapisuj średnią co 3 legi.',
    goal: 'Średnia z ostatnich 3 legów nie niższa o więcej niż 5 od pierwszych 3.',
    app: 'X01 501 z botem {bot}',
    needs: ['bot'],
  },
  {
    id: 'dr-stamina-doubles-end',
    name: 'Double na zmęczeniu',
    area: ['stamina', 'doubles'],
    avg: [0, 200],
    min: 10,
    how: 'Na początku i na końcu dłuższej sesji po 30 lotek w {D}. Ten sam cel, inne zmęczenie.',
    goal: 'Wynik końcowy nie gorszy o więcej niż 2 trafienia od początkowego.',
    app: null,
    needs: ['D'],
  },
  {
    id: 'dr-stamina-intervals',
    name: 'Interwały 20/5',
    area: ['stamina', 'routine'],
    avg: [0, 200],
    min: 30,
    how: '20 minut gry, 5 minut przerwy (siadasz, woda, rozluźnienie barku). Trzy takie bloki.',
    goal: 'Porównaj średnią z trzeciego bloku z pierwszym – spadek ponad 5 pkt to sygnał, by skracać sesje.',
    app: null,
    needs: [],
  },

  // --- rozgrzewka ---
  {
    id: 'dr-warm-5',
    name: 'Rozgrzewka 5 minut',
    area: ['warmup'],
    avg: [0, 200],
    min: 5,
    how: 'Po 6 lotek w 20, 19 i bulla, potem po 3 w D16, D20, D8. Bez liczenia punktów, luźne ramię, płynny rytm.',
    goal: 'Kończysz po 3 turach z rzędu ze wszystkimi lotkami w segmencie 20.',
    app: null,
    needs: [],
  },
  {
    id: 'dr-warm-atc',
    name: 'Rozgrzewka dookoła tarczy',
    area: ['warmup'],
    avg: [0, 200],
    min: 5,
    how: 'Pola 1–20 i bull, każde trafienie w segment się liczy. Szybka rozgrzewka, która przy okazji mierzy formę dnia.',
    goal: 'Zapisuj liczbę lotek – wyraźnie gorszy wynik niż zwykle to znak, by dłużej się rozgrzać.',
    app: 'Around the Clock',
    needs: [],
  },
  {
    id: 'dr-warm-easy-bot',
    name: 'Leg na rozruch',
    area: ['warmup'],
    avg: [0, 200],
    min: 5,
    how: 'Zanim zagrasz z botem {bot}, zagraj jeden leg z botem ok. 10 pkt słabszym. Wynik nieważny – łapiesz rytm.',
    goal: 'Pierwszy „prawdziwy” leg ma mieć średnią zbliżoną do Twojej zwykłej.',
    app: 'X01 501 z botem',
    needs: ['bot'],
  },
  {
    id: 'dr-warm-fav-first',
    name: 'Najpierw pewny double',
    area: ['warmup', 'doubles'],
    avg: [0, 200],
    min: 5,
    how: 'Pierwsze lotki dnia w {Dfav}: 3 trafienia i dopiero wtedy przechodzisz do punktowania.',
    goal: 'Policz lotki potrzebne na 3 trafienia – to szybki test, jak „siedzi” dziś ręka.',
    app: null,
    needs: ['Dfav'],
  },

  // --- rytm treningu ---
  {
    id: 'dr-routine-15',
    name: 'Sesja w 15 minut',
    area: ['routine'],
    avg: [0, 200],
    min: 15,
    how: '5 minut rozgrzewki, 5 minut w {D}, 5 minut Random Checkout {rc}. Krótko, ale z jednym konkretnym celem.',
    goal: 'Zapisz trafienia w {D} i skuteczność checkoutów – dwie liczby na dzień.',
    app: null,
    needs: ['D', 'rc'],
  },
  {
    id: 'dr-routine-log',
    name: 'Dziennik jednej liczby',
    area: ['routine'],
    avg: [0, 200],
    min: 5,
    how: 'Po treningu zapisz jedną liczbę (np. trafienia w {D} na 30 lotek) i jedno zdanie, co działało.',
    goal: 'Wpis po każdym treningu przez 2 tygodnie – potem porównaj pierwszy i ostatni tydzień.',
    app: null,
    needs: ['D'],
  },
  {
    id: 'dr-routine-3x20',
    name: 'Trzy razy po 20 minut',
    area: ['routine'],
    avg: [0, 200],
    min: 20,
    how: 'W tym tygodniu zamiast jednej długiej sesji zrób trzy po 20 minut w różne dni. Każda z jednym tematem.',
    goal: '3 dni z treningiem w tygodniu – liczy się regularność, nie suma godzin.',
    app: null,
    needs: [],
  },

  // --- różnorodność ---
  {
    id: 'dr-var-cricket',
    name: 'Cricket z botem',
    area: ['variety', 'scoring'],
    avg: [30, 200],
    min: 20,
    how: 'Cricket wymusza treble poza T20 (19, 18, 17…) i myślenie taktyczne. Dobra odmiana po kilku dniach samego X01.',
    goal: 'Licz trafione treble w grze; cel: więcej niż w poprzedniej.',
    app: 'Cricket',
    needs: [],
  },
  {
    id: 'dr-var-301',
    name: 'Krótkie 301',
    area: ['variety', 'checkout'],
    avg: [30, 200],
    min: 20,
    how: 'Legi 301 z botem {bot}: mniej punktowania, więcej zamknięć na godzinę gry.',
    goal: 'Skuteczność na doublach w 301 porównaj ze swoim CO% w 501.',
    app: 'X01 301 z botem {bot}',
    needs: ['bot'],
  },
  {
    id: 'dr-var-no-x01',
    name: 'Dzień bez X01',
    area: ['variety'],
    avg: [0, 200],
    min: 25,
    how: 'Jedna sesja tylko w innych trybach: Bob\'s 27, Cricket i Around the Clock. Świeży bodziec, inne cele.',
    goal: 'Zapisz po jednym wyniku z każdego trybu jako punkt odniesienia.',
    app: null,
    needs: [],
  },
  {
    id: 'dr-var-atc-trebles',
    name: 'Around the Clock na treble',
    area: ['variety', 'technique'],
    avg: [55, 200],
    min: 15,
    how: 'Kolejno T1 … T20, przejście dalej dopiero po trafieniu trebla. Uczy celowania w małe pola w każdym miejscu tarczy.',
    goal: 'Liczba lotek na pełną rundę; poniżej 100 to mocny wynik.',
    app: 'Around the Clock – tylko treble',
    needs: [],
  },

  // --- głowa ---
  {
    id: 'dr-mental-match-dart',
    name: 'Lotka meczowa',
    area: ['mental', 'doubles'],
    avg: [0, 200],
    min: 10,
    how: 'Wyobraź sobie leg decydujący: jedna lotka w {D} na mecz. Pełna rutyna, rzut, odejście od linii. 10 razy, rozłożone w sesji.',
    goal: 'Trafienia na 10 – i czy rutyna była za każdym razem identyczna.',
    app: null,
    needs: ['D'],
  },
  {
    id: 'dr-mental-must-hit',
    name: 'Nie kończysz, dopóki…',
    area: ['mental', 'doubles'],
    avg: [30, 200],
    min: 10,
    how: 'Na koniec sesji trafiasz {Dfav}, a potem {D}. Pudło w serii na {D} cofa Cię do {Dfav}.',
    goal: 'Liczba lotek do zaliczenia obu – zapisuj i skracaj.',
    app: null,
    needs: ['Dfav', 'D'],
  },
  {
    id: 'dr-mental-bot-up',
    name: 'Bot o poziom wyżej',
    area: ['mental'],
    avg: [0, 200],
    min: 20,
    how: 'Graj z botem ok. 5 pkt mocniejszym niż {bot}. Przegrane legi są wpisane w plan – ćwiczysz grę, gdy wynik ucieka.',
    goal: 'Wygraj 1 leg na 5; gdy wygrywasz 2 z 5, podnieś poziom.',
    app: 'X01 501 z botem',
    needs: ['bot'],
  },
  {
    id: 'dr-mental-reset',
    name: 'Reset po złej turze',
    area: ['mental', 'consistency'],
    avg: [0, 200],
    min: 20,
    how: 'X01 z botem {bot}: po każdej turze poniżej 26 zrób świadomy reset – krok w tył, długi wydech, jedno słowo-klucz.',
    goal: 'Policz, jak często tura po złej turze daje 45+.',
    app: 'X01 501 z botem {bot}',
    needs: ['bot'],
  },

  // --- technika ---
  {
    id: 'dr-tech-follow',
    name: 'Rzut z dokończeniem',
    area: ['technique'],
    avg: [0, 200],
    min: 10,
    how: '10 minut spokojnych rzutów w {T}: ręka po wypuszczeniu lotki kończy ruch wyprostowana, wskazując cel. Bez liczenia punktów.',
    goal: 'Na koniec 10 tur – ile lotek zostało w segmencie.',
    app: null,
    needs: ['T'],
  },
  {
    id: 'dr-tech-stance',
    name: 'Kontrola ustawienia',
    area: ['technique', 'consistency'],
    avg: [0, 200],
    min: 15,
    how: 'Zaznacz taśmą miejsce przedniej stopy i rzucaj zawsze z niego. Nagraj telefonem z boku 2–3 tury w {T}.',
    goal: 'Na nagraniu sprawdź, czy łokieć zostaje wysoko, a głowa nie rusza się w czasie rzutu.',
    app: null,
    needs: ['T'],
  },
  {
    id: 'dr-tech-bull',
    name: 'Grupowanie na bullu',
    area: ['technique'],
    avg: [40, 200],
    min: 10,
    how: '20 tur w bulla. Bull jest na środku, więc błąd w każdą stronę widać tak samo – to lustro Twojego rozrzutu.',
    goal: 'Lotki w bullu (25 lub 50) na 60 rzuconych; zapisz też, w którą stronę uciekają pudła.',
    app: null,
    needs: [],
  },
  {
    id: 'dr-tech-rhythm',
    name: 'Stały rytm',
    area: ['technique'],
    avg: [0, 200],
    min: 10,
    how: '20 tur w {T} w równym tempie: w myślach „cel – zamach – rzut”. Ten sam czas na każdą lotkę, bez pośpiechu i bez zawieszania.',
    goal: 'Ile tur na 20 miało równy rytm wszystkich trzech lotek.',
    app: null,
    needs: ['T'],
  },
  {
    id: 'dr-tech-aim-dart',
    name: 'Celuj w pierwszą lotkę',
    area: ['technique', 'scoring'],
    avg: [40, 200],
    min: 10,
    how: 'Pierwsza lotka w {T}, dwie kolejne celujesz w nią, nie w pole. Uczysz się powtarzać ten sam rzut.',
    goal: 'Ile tur na 20 ma wszystkie 3 lotki w tym samym segmencie.',
    app: null,
    needs: ['T'],
  },
];

const COACH_TIPS = [
  // --- scoring ---
  { id: 'tp-scoring-segment', area: ['scoring'], text: 'Średnią robi nie T20, tylko unikanie 1 i 5. Tura 20-20-20 to 60 – lepsza niż T20 i dwa pudła w jedynkę.' },
  { id: 'tp-scoring-center', area: ['scoring', 'technique'], text: 'Przy dużym rozrzucie (średnia poniżej ~35) celowanie bliżej środka tarczy daje statystycznie więcej punktów niż w T20. Gdy grupowanie się zacieśni, wróć do T20.' },
  { id: 'tp-scoring-t19', area: ['scoring'], text: 'Gdy dwie lotki zasłaniają T20, trzecią rzuć w T19. Lepiej świadomie zmienić cel, niż odbić się od własnych lotek.' },
  { id: 'tp-scoring-t19-miss', area: ['scoring'], text: 'Jeśli często lądujesz w 5 i 1 obok T20, sprawdź T19: sąsiedzi to 7 i 3, więc pudło boli mniej. Porównaj średnie na treningu.' },
  { id: 'tp-scoring-first9', area: ['scoring'], text: 'Pierwsze 9 lotek legu to najłatwiejsze punkty: nie myślisz jeszcze o zamknięciu. Jeśli tu tracisz, problemem jest rozgrzewka albo skupienie na starcie.' },
  { id: 'tp-scoring-no-chase', area: ['scoring', 'mental'], text: 'Po dwóch trafionych treblach nie „dociskaj” trzeciej lotki. Ten sam rzut co poprzednie – 180 przychodzi z powtarzalności, nie z siły.' },
  { id: 'tp-scoring-low-leave', area: ['scoring', 'checkout'], text: 'Przy reszcie ok. 170–200 myśl już o tym, co zostawisz. Czasem T19 zamiast T20 daje resztę z czystą drogą zamknięcia.' },

  // --- double ---
  { id: 'tp-doubles-d16', area: ['doubles'], text: 'D16 to dobry wybór domowego doubla: pudło w single zostawia 16 (D8), potem 8 (D4) i dalej. Masz kilka szans bez nowej ustawki.' },
  { id: 'tp-doubles-d20', area: ['doubles'], text: 'D20 jest na górze tarczy, więc łatwo go „zobaczyć”, ale pudło w lewo daje 5, a w prawo 1 – obie reszty nieparzyste. Trenuj go, ale nie trzymaj się go na siłę.' },
  { id: 'tp-doubles-inside', area: ['doubles'], text: 'Celuj w środek pola doubla lub odrobinę do środka tarczy. Pudło do środka to zwykle single i dalsza gra, pudło na zewnątrz to zero.' },
  { id: 'tp-doubles-same-rhythm', area: ['doubles', 'technique'], text: 'Rzut na double nie powinien być wolniejszy ani ostrożniejszy niż na T20. Ten sam rytm, ta sama rutyna – zmienia się tylko cel.' },
  { id: 'tp-doubles-favorite', area: ['doubles'], text: 'Miej dwa „domowe” doubly, na które ustawiasz się świadomie, np. D16 i D20. Reszta doubli wystarczy na poziomie „nie panikuję”.' },
  { id: 'tp-doubles-count', area: ['doubles'], text: 'Licz skuteczność na doublach na lotki, nie na legi. 1 na 8 lotek to ok. 12% – i od tego warto zaczynać porównania.' },
  { id: 'tp-doubles-d8', area: ['doubles'], text: 'D16 i D8 leżą z boku tarczy, gdzie pole doubla biegnie pionowo. Jeśli Twoje pudła idą głównie w górę i w dół, tam taki błąd częściej mieści się w polu niż na D20.' },
  { id: 'tp-doubles-bull-late', area: ['doubles'], text: 'Bull na końcu checkoutu (np. 110, 170) to dla amatora rzadki gość. Jeśli masz wybór, wybierz drogę przez zwykły double.' },
  { id: 'tp-doubles-small-stats', area: ['doubles'], text: 'Statystyki pojedynczego doubla z kilkunastu lotek to głównie szum. Wnioski wyciągaj z kilkudziesięciu prób.' },

  // --- checkout ---
  { id: 'tp-checkout-even', area: ['checkout'], text: 'Unikaj nieparzystych reszt pod double: z 33 musisz trafić single, zanim w ogóle rzucisz w double. Ustaw się na parzyste.' },
  { id: 'tp-checkout-plan-b', area: ['checkout'], text: 'Przed checkoutem znaj też plan B: co rzucasz, gdy pierwsza lotka wpadnie w single zamiast trebla. Wahanie przy linii kosztuje więcej niż zła droga.' },
  { id: 'tp-checkout-no-treble-low', area: ['checkout'], text: 'Przy resztach 41–60 rzucaj single, nie treble. Z 57 to S17 D20 – treble w tym miejscu częściej psuje drogę, niż ją skraca.' },
  { id: 'tp-checkout-bogey', area: ['checkout'], text: 'Liczby 159, 162, 163, 165, 166, 168 i 169 nie dają się zamknąć trzema lotkami. Przy resztach powyżej 158 graj tak, by ich nie zostawić.' },
  { id: 'tp-checkout-setup-shot', area: ['checkout'], text: 'Gdy nie masz zamknięcia, ostatnia lotka tury ma ustawić double, a nie dobić punkty. 40 lub 32 po turze to często lepiej niż 10 pkt więcej.' },
  { id: 'tp-checkout-two-visits', area: ['checkout'], text: 'Reszty 100–130 to dla większości amatorów zadanie na dwie tury. Pierwsza tura ma zostawić prosty double, nie zamknąć za wszelką cenę.' },
  { id: 'tp-checkout-say-route', area: ['checkout', 'mental'], text: 'Zanim podejdziesz do linii, powiedz w myślach całą drogę. Kiedy rzucasz, już nie liczysz – tylko celujesz.' },
  { id: 'tp-checkout-36', area: ['checkout'], text: '36 (D18) i 40 (D20) wyglądają podobnie, ale z 36 po pudle w single zostaje 18 (D9). Znaj „łańcuchy” swoich doubli.' },
  { id: 'tp-checkout-rc-range', area: ['checkout'], text: 'W Random Checkout trenuj ten przedział, w którym masz najsłabszą skuteczność, a nie ten, który najlepiej wychodzi. Wygodny trening rzadko coś zmienia.' },
  { id: 'tp-checkout-odd-single', area: ['checkout'], text: 'Z nieparzystej reszty pod 40 rzucaj single, który zostawia D16 lub D20: z 37 to S5 D16, z 39 – S7 D16.' },

  // --- równość ---
  { id: 'tp-cons-bad-legs', area: ['consistency'], text: 'Średnią częściej podnosi wyeliminowanie słabych legów niż granie lepszych. Sprawdź, co dzieje się w Twoich najgorszych legach – zwykle to doubly albo dekoncentracja.' },
  { id: 'tp-cons-routine', area: ['consistency', 'technique'], text: 'Równość zaczyna się od rutyny: to samo ustawienie stopy, ten sam chwyt, ten sam rytm. Bez tego każdy leg jest losowaniem od nowa.' },
  { id: 'tp-cons-median', area: ['consistency'], text: 'Oceniaj formę po medianie z kilku sesji, nie po najlepszym dniu. Rekord pokazuje sufit, mediana – na co możesz liczyć w meczu.' },
  { id: 'tp-cons-low-scores', area: ['consistency', 'scoring'], text: 'Licz tury poniżej 26. Każda taka tura to praktycznie 3 stracone lotki – ich eliminacja to najtańszy zysk średniej.' },
  { id: 'tp-cons-same-darts', area: ['consistency'], text: 'Graj stale tymi samymi lotkami, lotkami tej samej wagi i z tymi samymi piórkami. Zmiana sprzętu „na poprawę formy” zwykle tylko dokłada zmienną.' },
  { id: 'tp-cons-tempo', area: ['consistency'], text: 'Gdy legi Ci falują, zwolnij odrobinę między turami. Pośpiech po dobrej turze psuje równość tak samo jak nerwy po złej.' },

  // --- wytrzymałość ---
  { id: 'tp-stamina-stop', area: ['stamina'], text: 'Gdy forma spada wyraźnie przez kilka legów z rzędu, kończ sesję albo zrób przerwę. Trening na zmęczeniu utrwala gorszy rzut.' },
  { id: 'tp-stamina-water', area: ['stamina'], text: 'Woda przy tarczy i krótka przerwa co 20–30 minut robią więcej dla długiej sesji niż kolejny leg „na przełamanie”.' },
  { id: 'tp-stamina-shoulder', area: ['stamina', 'technique'], text: 'Jeśli pod koniec sesji lotki lądują niżej, zwykle męczy się bark i łokieć opada. Krótkie rozciąganie i przerwa wracają rzut na miejsce.' },
  { id: 'tp-stamina-sit', area: ['stamina'], text: 'W meczu z botem siadaj albo odchodź od linii w czasie jego tury. Stanie przy tarczy cały czas męczy bardziej, niż się wydaje.' },
  { id: 'tp-stamina-plan', area: ['stamina', 'routine'], text: 'Zaplanuj długość sesji przed startem. Granie „do skutku” kończy się zwykle na najgorszym legu dnia, a to zostaje w głowie.' },
  { id: 'tp-stamina-focus', area: ['stamina', 'mental'], text: 'Spadek formy w długiej sesji to często zmęczenie głowy, nie ręki. Jeśli łapiesz się na rzucaniu bez rutyny, czas na przerwę.' },

  // --- rozgrzewka ---
  { id: 'tp-warmup-why', area: ['warmup'], text: 'Jeśli pierwsze legi sesji są wyraźnie słabsze od kolejnych, to nie pech – po prostu zaczynasz mecz bez rozgrzewki.' },
  { id: 'tp-warmup-short', area: ['warmup'], text: 'Rozgrzewka nie musi być długa: 5 minut luźnych rzutów w 20, bulla i dwa ulubione doubly wystarcza większości graczy.' },
  { id: 'tp-warmup-arm', area: ['warmup', 'technique'], text: 'Przed pierwszą lotką rozkręć bark i nadgarstek. Zimne mięśnie skracają zamach i lotki lecą niżej.' },
  { id: 'tp-warmup-doubles', area: ['warmup', 'doubles'], text: 'W rozgrzewce rzuć też kilka lotek w doubly. Pierwszy double meczu nie powinien być pierwszym doublem dnia.' },
  { id: 'tp-warmup-no-score', area: ['warmup'], text: 'W rozgrzewce nie licz punktów. Szukasz płynnego rytmu i czucia lotki, a nie wyniku.' },
  { id: 'tp-warmup-same', area: ['warmup', 'routine'], text: 'Rób zawsze tę samą rozgrzewkę. Wtedy po kilku minutach wiesz, czy ręka „siedzi”, czy dziś trzeba odpuścić ambitny plan.' },

  // --- rytm treningu ---
  { id: 'tp-routine-short', area: ['routine'], text: 'Cztery sesje po 20 minut w tygodniu dają zwykle więcej niż jedna dwugodzinna. Mózg utrwala ruch między treningami, nie w ich trakcie.' },
  { id: 'tp-routine-deliberate', area: ['routine'], text: 'Trening ma mieć cel i liczbę na końcu. Godzina luźnego rzucania to dobra zabawa, ale słaby trening.' },
  { id: 'tp-routine-weakness', area: ['routine'], text: 'Najwięcej zyskujesz, trenując to, czego nie lubisz. Jeśli zawsze zaczynasz od T20, a doubly zostawiasz na koniec, odwróć kolejność.' },
  { id: 'tp-routine-rest-day', area: ['routine'], text: 'Dzień przerwy po kilku dniach grania to nie strata. Często po nim rzucasz luźniej niż w czwartym dniu z rzędu.' },
  { id: 'tp-routine-gap', area: ['routine'], text: 'Po dłuższej przerwie nie oczekuj od razu starej średniej. Pierwsze 2–3 sesje traktuj jako powrót rytmu, nie test formy.' },
  { id: 'tp-routine-track', area: ['routine'], text: 'Zapisuj jedną liczbę z każdego treningu. Bez pomiaru łatwo wierzyć, że trenujesz dobrze, bo dużo rzucasz.' },
  { id: 'tp-routine-match-vs-train', area: ['routine', 'variety'], text: 'Zachowaj proporcje: mniej więcej połowa czasu na ćwiczenia celowane, połowa na mecze. Same mecze utrwalają nawyki, same ćwiczenia nie uczą presji.' },
  { id: 'tp-routine-sleep', area: ['routine'], text: 'Gorszy dzień po nieprzespanej nocy to fizjologia, nie spadek umiejętności. Nie oceniaj formy po jednej sesji.' },

  // --- różnorodność ---
  { id: 'tp-variety-cricket', area: ['variety'], text: 'Cricket ćwiczy treble 15–20 i bulla, czyli pola, których w X01 prawie nie dotykasz. Dobra odmiana raz w tygodniu.' },
  { id: 'tp-variety-301', area: ['variety', 'checkout'], text: 'Gdy słabym punktem są zamknięcia, graj częściej 301: mniej punktowania, więcej checkoutów w tym samym czasie.' },
  { id: 'tp-variety-one-mode', area: ['variety'], text: 'Jeśli od tygodni grasz tylko jeden tryb, Twoje statystyki mierzą głównie przyzwyczajenie. Nowy format szybko pokaże luki.' },
  { id: 'tp-variety-bobs', area: ['variety', 'bobs'], text: 'Bob\'s 27 raz na kilka dni to najprostszy test wszystkich doubli naraz. Wynik szybko pokaże, które pola omijasz w meczach.' },
  { id: 'tp-variety-atc', area: ['variety', 'technique'], text: 'Around the Clock zmusza do celowania w każde miejsce tarczy. To dobry sposób, by poczuć, że 3 i 11 też są do trafienia.' },
  { id: 'tp-variety-fun', area: ['variety', 'mental'], text: 'Raz na jakiś czas zagraj coś tylko dla zabawy. Trening, który cieszy, łatwiej powtarzać przez miesiące.' },

  // --- Bob's 27 ---
  { id: 'tp-bobs-score', area: ['bobs'], text: 'W Bob\'s 27 każdy double liczy się tak samo jak w meczu: nie ma „łatwych” rund. Pełna rutyna przed każdą serią.' },
  { id: 'tp-bobs-high-doubles', area: ['bobs', 'doubles'], text: 'W Bob\'s 27 najwięcej punktów tracisz na D15–D20 i bullu, bo pudło tam kosztuje 30–50. Jeśli wynik się nie poprawia, trenuj osobno górną połowę.' },
  { id: 'tp-bobs-trend', area: ['bobs'], text: 'Wynik Bob\'s 27 mocno skacze między rundami. Patrz na średnią z kilku rund, a nie na pojedynczy rekord czy wpadkę.' },
  { id: 'tp-bobs-negative', area: ['bobs', 'mental'], text: 'Wynik na minusie w Bob\'s 27 to norma dla większości amatorów. Liczy się kierunek, w którym idzie, a nie znak.' },
  { id: 'tp-bobs-first-dart', area: ['bobs', 'doubles'], text: 'Pierwsza lotka w serii Bob\'s 27 jest najważniejsza – po trafieniu reszta rzuca się luźniej. Daj jej najwięcej uwagi.' },

  // --- głowa ---
  { id: 'tp-mental-process', area: ['mental'], text: 'Myśl o następnej lotce, nie o wyniku legu. Na wynik nie masz wpływu w tej sekundzie, na rzut – masz.' },
  { id: 'tp-mental-breath', area: ['mental'], text: 'Przed lotką na mecz zrób jeden spokojny, długi wydech. Spowalnia tętno i rozluźnia ramię.' },
  { id: 'tp-mental-key-word', area: ['mental', 'technique'], text: 'Wybierz jedno słowo-klucz do rzutu, np. „dokończ” albo „spokojnie”. Jedno, nie pięć wskazówek naraz.' },
  { id: 'tp-mental-missed-double', area: ['mental', 'doubles'], text: 'Po pudle na double wróć do rutyny, a nie do analizy. Analizę zostaw na trening – w meczu tylko następna lotka.' },
  { id: 'tp-mental-bot', area: ['mental'], text: 'Bot nie męczy się i nie denerwuje. Jeśli z nim przegrywasz końcówki, to dobry test – presja jest w Tobie, nie w rywalu.' },
  { id: 'tp-mental-lead', area: ['mental'], text: 'Prowadząc w legu, nie zwalniaj i nie „pilnuj” wyniku. Rzucaj tak samo jak przy stanie 0:0.' },
  { id: 'tp-mental-bad-day', area: ['mental'], text: 'Zły dzień zdarza się każdemu. Zamiast walczyć do nocy, zakończ sesję prostym ćwiczeniem, które wychodzi – głowa zapamięta dobry koniec.' },
  { id: 'tp-mental-expect', area: ['mental'], text: 'Nawet zawodowcy trafiają double rzadziej niż co drugą lotkę. Pudło to część gry, a nie dowód, że „nie umiesz”.' },

  // --- technika ---
  { id: 'tp-tech-follow', area: ['technique'], text: 'Dokończ ruch: po wypuszczeniu lotki ręka idzie dalej w stronę celu. Urwany rzut to najczęstsza przyczyna lotek „pod” polem.' },
  { id: 'tp-tech-elbow', area: ['technique'], text: 'Łokieć ma być punktem obrotu – w czasie zamachu stoi w miejscu, a podnosi się dopiero przy wypuszczeniu lotki.' },
  { id: 'tp-tech-stance', area: ['technique'], text: 'Stój stabilnie, ciężar głównie na przedniej nodze, ciało bez kołysania. Każdy ruch tułowia to dodatkowy rozrzut.' },
  { id: 'tp-tech-grip', area: ['technique'], text: 'Trzymaj lotkę na tyle mocno, żeby jej nie zgubić, i na tyle lekko, żeby palce nie bielały. Zaciśnięty chwyt psuje wypuszczenie.' },
  { id: 'tp-tech-eyes', area: ['technique'], text: 'Patrz na mały punkt w polu, nie na całe pole. „Celuj w T20” to za mało – wybierz konkretne miejsce w treblu.' },
  { id: 'tp-tech-video', area: ['technique'], text: 'Nagraj kilka tur telefonem z boku. Raz na miesiąc wystarczy, żeby zobaczyć, czy rzut nie zmienił się bez Twojej wiedzy.' },
  { id: 'tp-tech-misses', area: ['technique'], text: 'Patrz, gdzie lądują pudła. Pudła stale w jedną stronę to błąd techniki do poprawienia; pudła we wszystkie strony to zwykle rytm i skupienie.' },
  { id: 'tp-tech-one-change', area: ['technique', 'routine'], text: 'Zmieniaj w rzucie jedną rzecz naraz i daj jej co najmniej tydzień. Kilka zmian jednocześnie nie pozwoli ocenić, co pomogło.' },
  { id: 'tp-tech-oche', area: ['technique', 'consistency'], text: 'Sprawdź raz wymiary: środek bulla na 173 cm, linia 237 cm od tarczy (od jej przedniej płaszczyzny). Inne ustawienie w domu zafałszuje statystyki.' },
];

// Orientacyjne normy amatorów (X01 501, double-out) – szacunek, nie pomiar.
const COACH_BENCH = [
  { avg: 0, label: 'początkujący', co: 7, t100: 0.2, dartsLeg: 60, bobs: -225 },
  { avg: 30, label: 'rekreacyjny', co: 12, t100: 0.5, dartsLeg: 43, bobs: -110 },
  { avg: 40, label: 'amator', co: 16, t100: 0.8, dartsLeg: 34, bobs: -20 },
  { avg: 50, label: 'solidny amator', co: 21, t100: 1.3, dartsLeg: 28, bobs: 85 },
  { avg: 60, label: 'mocny amator', co: 26, t100: 1.7, dartsLeg: 24, bobs: 185 },
  { avg: 70, label: 'zaawansowany', co: 31, t100: 2.1, dartsLeg: 21, bobs: 280 },
  { avg: 80, label: 'bardzo mocny', co: 36, t100: 2.5, dartsLeg: 19, bobs: 370 },
];

// Drogi zamknięcia (double-out). Dla 101–110 drogi przez single zamiast bulla – pewniejsze dla amatora.
const COACH_CHECKOUTS = {
  41: 'S9 D16', 42: 'S10 D16', 43: 'S3 D20', 44: 'S4 D20', 45: 'S13 D16',
  46: 'S6 D20', 47: 'S15 D16', 48: 'S16 D16', 49: 'S17 D16', 50: 'S18 D16',
  51: 'S19 D16', 52: 'S20 D16', 53: 'S13 D20', 54: 'S14 D20', 55: 'S15 D20',
  56: 'S16 D20', 57: 'S17 D20', 58: 'S18 D20', 59: 'S19 D20', 60: 'S20 D20',
  61: 'T15 D8', 62: 'T10 D16', 63: 'T13 D12', 64: 'T16 D8', 65: 'T19 D4',
  66: 'T10 D18', 67: 'T17 D8', 68: 'T20 D4', 69: 'T19 D6', 70: 'T18 D8',
  71: 'T13 D16', 72: 'T16 D12', 73: 'T19 D8', 74: 'T14 D16', 75: 'T17 D12',
  76: 'T20 D8', 77: 'T19 D10', 78: 'T18 D12', 79: 'T19 D11', 80: 'T20 D10',
  81: 'T19 D12', 82: 'T14 D20', 83: 'T17 D16', 84: 'T20 D12', 85: 'T15 D20',
  86: 'T18 D16', 87: 'T17 D18', 88: 'T20 D14', 89: 'T19 D16', 90: 'T20 D15',
  91: 'T17 D20', 92: 'T20 D16', 93: 'T19 D18', 94: 'T18 D20', 95: 'T19 D19',
  96: 'T20 D18', 97: 'T19 D20', 98: 'T20 D19', 99: 'T19 S10 D16', 100: 'T20 D20',
  101: 'T20 S9 D16', 102: 'T20 S10 D16', 103: 'T20 S3 D20', 104: 'T20 S12 D16', 105: 'T20 S13 D16',
  106: 'T20 S14 D16', 107: 'T19 S18 D16', 108: 'T20 S16 D16', 109: 'T20 S17 D16', 110: 'T20 S18 D16',
  111: 'T20 S19 D16', 112: 'T20 S12 D20', 113: 'T20 S13 D20', 114: 'T20 S14 D20', 115: 'T20 S15 D20',
  116: 'T20 S16 D20', 117: 'T20 S17 D20', 118: 'T20 S18 D20', 119: 'T19 T10 D16', 120: 'T20 S20 D20',
  121: 'T17 T10 D20', 122: 'T20 T10 D16', 123: 'T19 T16 D9', 124: 'T20 T16 D8', 125: 'T20 T19 D4',
  126: 'T19 T19 D6', 127: 'T20 T17 D8', 128: 'T18 T14 D16', 129: 'T19 T16 D12', 130: 'T20 T20 D5',
  131: 'T20 T13 D16', 132: 'T20 T16 D12', 133: 'T20 T19 D8', 134: 'T20 T14 D16', 135: 'T20 T17 D12',
  136: 'T20 T20 D8', 137: 'T20 T19 D10', 138: 'T20 T18 D12', 139: 'T20 T13 D20', 140: 'T20 T20 D10',
  141: 'T20 T19 D12', 142: 'T20 T14 D20', 143: 'T20 T17 D16', 144: 'T20 T20 D12', 145: 'T20 T15 D20',
  146: 'T20 T18 D16', 147: 'T20 T17 D18', 148: 'T20 T16 D20', 149: 'T20 T19 D16', 150: 'T20 T18 D18',
  151: 'T20 T17 D20', 152: 'T20 T20 D16', 153: 'T20 T19 D18', 154: 'T20 T18 D20', 155: 'T20 T19 D19',
  156: 'T20 T20 D18', 157: 'T20 T19 D20', 158: 'T20 T20 D19', 160: 'T20 T20 D20', 161: 'T20 T17 DB',
  164: 'T20 T18 DB', 167: 'T20 T19 DB', 170: 'T20 T20 DB',
};

const COACH_OPENERS = [
  'Dzień dobry przy tarczy. Najpierw rozgrzewka, potem ambicje.',
  'Dziś jeden cel na trening. Jeden, nie pięć.',
  'Tarcza nie ucieknie, ale forma bez treningu – owszem.',
  'Krótko i konkretnie: 20 minut z celem bije godzinę bez planu.',
  'Twoje liczby już wiedzą, co dziś trenujemy. Zobacz niżej.',
  'Double same się nie trafią. Ale mogą zacząć częściej.',
  'Dobra sesja to ta, po której masz jedną liczbę do porównania.',
  'Mistrzowie też pudłują. Po prostu wracają do rutyny szybciej.',
  'Dziś mniej rzucania na pamięć, więcej rzucania z celem.',
  'Każda lotka to nowa szansa. Nawet po turze za 3 punkty.',
  'Rutyna nie jest nudna. Nudne jest wieczne zaczynanie od zera.',
  'Plan na dziś: trenujesz to, czego nie lubisz. Wiem, wiem.',
  'Zmierz, rzuć, zapisz. Tyle wystarczy, żeby iść do przodu.',
  'Średnia rośnie po cichu – między sesjami, nie w ich trakcie.',
  'Bot nie ma złych dni. Ty możesz mieć dobre.',
  'Lepiej 3 razy po 20 minut niż raz do północy.',
  'Spokojna ręka, spokojna głowa. Reszta to powtórzenia.',
  'Dziś sprawdzamy, ile z wczorajszej pracy zostało w ręce.',
  'Jeśli D1 Cię prześladuje – nie jesteś sam.',
  'Cel na dziś: mniej złych tur, nie więcej maksów.',
  'Trening to nie mecz. Możesz się mylić, byle świadomie.',
  'Każdy checkout zaczyna się od dobrej ustawki.',
  'Lotki gotowe? To zaczynamy od tego, co boli najbardziej.',
  'Postęp w darcie jest powolny, ale się sumuje. Jak średnia.',
  'Nie musisz grać idealnie. Wystarczy trochę lepiej niż tydzień temu. 🎯',
];

// ===== src/modules/coach.js =====
// ---------------------------------------------------------------------------
// modules/coach.js – „Trener”: codzienna analiza historii gry i plan treningu (bez serwera, bez AI)
//
// Liczy wyłącznie lokalnie: dane innych modułów z cache (X01, Bob's 27, Random Checkout),
// indeks meczów (aktywność, sesje, formaty) i – dla celności – lotki ostatnich meczów X01 z magazynu.
// Zero zapytań do API. Włączany kliknięciem (opcja modułu „on”); liczy dopiero, gdy zakładka jest otwarta.
//
// Żeby nie było monotonnie:
//   • ziarno dnia (data + konto) wybiera warianty tekstów, ćwiczenia, poradę i hasło – w ciągu dnia stałe,
//     następnego dnia inne;
//   • historia ostatnich dni (meta 'coach' w IndexedDB konta) – porada nie wraca przez ~30 dni,
//     ćwiczenie przez ~6 dni, a „cel dnia” wczorajszy dostaje mniejszą wagę (rotacja między najważniejszymi);
//   • „Od ostatniej wizyty” porównuje liczby z poprzednim dniem, w którym otwarto trenera.
// Wiedza (ćwiczenia, porady, normy, drogi zamknięć) jest w coach-kb.js.
// ---------------------------------------------------------------------------

registerModule({
  id: 'coach',
  name: 'Trener',
  group: 'coach',
  raw: true,
  index: true, // lekki indeks wszystkich meczów; reszta danych z cache modułów
  variants: null,

  async render(index, ctx) {
    if (ctx.opt('on', '0') !== '1') return coachIntro();
    const acct = await currentAccount();
    const A = await coachAnalyze(acct, index);
    if (accountId !== acct) return '';
    const view = await coachPlanDay(acct, A);
    if (accountId !== acct) return '';
    coachLast = { A, view };
    return coachHtml(A, view, ctx.wide);
  },

  async onAction(name, el, ctx) {
    if (name !== 'report' || !coachLast) return;
    const text = coachReport(coachLast.A, coachLast.view);
    try { await navigator.clipboard.writeText(text); ctx.setStatus('Skopiowano raport – wklej go do rozmowy z AI.', COLORS.good); } catch (e) {
      const box = el.closest('section, details') || el.parentNode;
      const ta = document.createElement('textarea');
      ta.value = text; ta.readOnly = true; ta.style.cssText = 'width:100%;height:160px;margin-top:8px;background:#0b1220;color:#e5e7eb;border:1px solid #334766;border-radius:8px;font:11px monospace';
      box.appendChild(ta); ta.select();
      ctx.setStatus('Schowek niedostępny – zaznaczyłem raport, skopiuj go Ctrl+C.');
    }
  },
});

let coachLast = null; // ostatnia analiza (do raportu dla AI)

/** Reset trenera (Ustawienia): znowu ekran włączenia, historia porad i ćwiczeń od zera. Bez API. */
async function coachReset(acct) {
  setModuleOpt('coach', 'on', '0');
  coachLast = null;
  await rawTx(await rawDb(acct), ['meta'], 'readwrite', (tx) => tx.objectStore('meta').delete('coach'));
}

function coachIntro() {
  // ilustracja: tarcza z lotkami w T20 i D20, wokół „notatki trenera”
  const hero = '<svg class="ads-i ads-hero" width="150" height="112" viewBox="0 0 150 112" fill="none" aria-hidden="true">' +
    '<circle cx="75" cy="58" r="52" fill="#1d3a6e" opacity=".35"/>' + artBoard(75, 58, 38) +
    artDart(75, 34.5, -38, 1.2) + artDart(77, 58, -12, 1.2) +
    '<g transform="translate(8 18) rotate(-8)"><rect width="34" height="24" rx="5" fill="#0b1220" stroke="#334766"/><path d="M6 8h22M6 13h16M6 18h19" stroke="#60a5fa" stroke-width="2" stroke-linecap="round"/></g>' +
    '<g transform="translate(110 70) rotate(7)"><rect width="34" height="26" rx="5" fill="#0b1220" stroke="#334766"/><path d="M6 19l6-6 5 4 10-9" stroke="#22c55e" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></g>' +
    '<path d="M122 22l2 5 5 2-5 2-2 5-2-5-5-2 5-2Z" fill="#facc15"/><path d="M20 84l1.5 3.5 3.5 1.5-3.5 1.5-1.5 3.5-1.5-3.5-3.5-1.5 3.5-1.5Z" fill="#93c5fd"/></svg>';
  const ic = (d, col) => '<span class="ads-feati" style="color:' + col + '"><svg class="ads-i" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg></span>';
  const feat = (i, t, d) => '<div class="ads-feat">' + i + '<div><b>' + t + '</b><small>' + d + '</small></div></div>';
  return '<div class="ads-span" style="margin:10px 0;padding-top:8px;border-top:1px solid #333"><div class="ads-intro">' + hero +
    '<div class="ads-intro-t">Twój osobisty trener</div>' +
    '<div class="ads-intro-s">Codziennie przegląda Twoje mecze i mówi, nad czym dziś popracować – konkretnie, z liczbami.</div>' +
    '<div class="ads-feats">' +
      feat(ic('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".8" fill="currentColor"/>', '#f87171'), 'Cel na dziś', 'najważniejsza rzecz do poprawy') +
      feat(ic('<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/>', '#60a5fa'), 'Plan treningu', 'ćwiczenia pod Twoje słabe pola') +
      feat(ic('<path d="M4 19V9M10 19V5M16 19v-7M21 19H3"/>', '#22c55e'), 'Postępy', 'co się zmieniło od ostatniej wizyty') +
      feat(ic('<path d="M12 3a6 6 0 0 0-3.5 10.9V17h7v-3.1A6 6 0 0 0 12 3ZM9.5 20.5h5"/>', '#facc15'), 'Wiedza dnia', 'porada i droga zamknięcia') +
    '</div>' +
    '<button class="ads-btn primary ads-intro-b" data-ads-set="on" data-ads-val="1">Włącz trenera</button>' +
    '<div class="ads-intro-n"><svg class="ads-i" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>' +
    'Liczy w tej przeglądarce z już pobranych meczów – bez dodatkowych zapytań i bez wysyłania danych. Wnioski są orientacyjne.</div>' +
    '</div></div>';
}

// ---------- narzędzia ----------

const coachDay = (d) => { const x = d ? new Date(d) : new Date(); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
const coachDaysAgo = (iso, now) => Math.floor((coachDayStart(now) - coachDayStart(new Date(iso))) / 86400000);
const coachDayStart = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };

/** Liczba z tekstu (FNV-1a) – ziarno losowania. */
function coachHash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Deterministyczny generator (mulberry32) dla danego tekstu-ziarna. */
function coachRng(seed) {
  let a = coachHash(seed);
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const coachPick = (rnd, arr) => arr[Math.floor(rnd() * arr.length)];

/** Wybór ważony: items = [{ w, ... }]. */
function coachWeighted(rnd, items) {
  const tot = items.reduce((a, x) => a + Math.max(0, x.w), 0);
  if (!tot) return items[0] || null;
  let r = rnd() * tot;
  for (const x of items) { r -= Math.max(0, x.w); if (r <= 0) return x; }
  return items[items.length - 1];
}

/** Normy dla średniej (interpolacja liniowa między wpisami COACH_BENCH). */
function coachBench(avg) {
  const B = COACH_BENCH;
  if (avg == null) return null;
  if (avg <= B[0].avg) return B[0];
  for (let i = 1; i < B.length; i++) {
    if (avg < B[i].avg) {
      const a = B[i - 1], b = B[i], u = (avg - a.avg) / (b.avg - a.avg), o = { avg, label: a.label };
      for (const k of ['co', 't100', 'dartsLeg', 'bobs']) o[k] = a[k] + (b[k] - a[k]) * u;
      return o;
    }
  }
  return B[B.length - 1];
}

const coachF = (v, n) => (v == null ? '–' : fx(v, n == null ? 1 : n).replace('.', ','));
const coachPct = (v) => (v == null ? '–' : Math.round(v) + '%');
const coachDartName = (k) => (k === 'DB' || k === 'D25' ? 'Bull' : k);

// ---------- analiza ----------

/** Zbiera liczby z cache modułów, indeksu i (celność) z ostatnich meczów X01. Nie wysyła zapytań. */
async function coachAnalyze(acct, index) {
  const now = new Date();
  const cache = await loadCache(acct);
  const mm = (id) => { const m = modules.find((x) => x.id === id); return m ? moduleMatches(cache, m) : []; };
  const A = { now, acct, day: coachDay(now), n: { idx: index.length } };

  // --- aktywność i sesje (wszystkie warianty) ---
  const idx = index.filter((m) => m.finishedAt).sort((a, b) => new Date(a.finishedAt) - new Date(b.finishedAt));
  const gap = getSetting('sessionGapMin') * 60000;
  const sess = [];
  for (const m of idx) {
    const t = new Date(m.finishedAt).getTime(), c = m.createdAt ? new Date(m.createdAt).getTime() : t;
    const cur = sess[sess.length - 1];
    if (!cur || c - cur.end > gap) sess.push({ start: c, end: t, matches: 1, darts: m.darts || 0, v: { [m.variant]: m.darts || 0 } });
    else { cur.end = Math.max(cur.end, t); cur.matches++; cur.darts += m.darts || 0; cur.v[m.variant] = (cur.v[m.variant] || 0) + (m.darts || 0); }
  }
  const days = new Set(idx.map((m) => coachDay(m.finishedAt)));
  const last = idx[idx.length - 1];
  A.act = {
    lastAt: last ? last.finishedAt : null,
    idle: last ? coachDaysAgo(last.finishedAt, now) : null,
    days7: [...days].filter((d) => coachDaysAgo(d + 'T12:00:00', now) < 7).length,
    days28: [...days].filter((d) => coachDaysAgo(d + 'T12:00:00', now) < 28).length,
    streak: 0, sessions: sess,
  };
  for (let i = days.has(coachDay(now)) ? 0 : 1; ; i++) { const d = new Date(now); d.setDate(d.getDate() - i); if (!days.has(coachDay(d))) break; A.act.streak++; }
  const s28 = sess.filter((s) => now - s.end < 28 * 86400000);
  const mins = s28.map((s) => (s.end - s.start) / 60000).filter((x) => x > 0).sort((a, b) => a - b);
  A.act.sessMin = mins.length ? mins[Math.floor(mins.length / 2)] : null;
  A.act.sess28 = s28.length;
  const mix = {};
  for (const s of s28) for (const v of Object.keys(s.v)) mix[v] = (mix[v] || 0) + s.v[v];
  A.act.mix = mix;
  A.act.mixTot = Object.values(mix).reduce((a, b) => a + b, 0);

  // --- X01 (najczęstsza grupa ustawień w ostatnich 60 dniach) ---
  const xs = x01Flat(mm('x01sessions'));
  const xc = x01Flat(mm('x01checkout'));
  const xp = x01Flat(mm('x01profile'));
  const keyCount = {};
  for (const l of xs) if (now - new Date(l.at) < 60 * 86400000 || xs.length < 30) keyCount[l.key] = (keyCount[l.key] || 0) + 1;
  const key = Object.keys(keyCount).sort((a, b) => keyCount[b] - keyCount[a])[0] || null;
  const inKey = (list) => list.filter((l) => l.key === key);
  const X = inKey(xs);
  A.n.x01 = X.length;
  if (X.length) {
    const recentFrom = now - 14 * 86400000;
    let recent = X.filter((l) => new Date(l.at) >= recentFrom);
    if (recent.length < 15) recent = X.slice(-30);
    const r0 = new Date(recent[0].at).getTime();
    let base = X.filter((l) => new Date(l.at) < r0 && r0 - new Date(l.at) < 60 * 86400000);
    if (base.length < 15) base = X.filter((l) => new Date(l.at) < r0).slice(-60);
    const rest = (ls) => { const r = ls.filter((l) => l.darts > l.f9d); const d = r.reduce((a, l) => a + l.darts - l.f9d, 0); return d ? (r.reduce((a, l) => a + l.pts - l.f9, 0) / d) * 3 : null; };
    const legAvg = recent.filter((l) => l.darts >= 9).map((l) => (l.pts / l.darts) * 3);
    const m = mean(legAvg);
    const sd = legAvg.length > 5 ? Math.sqrt(mean(legAvg.map((v) => (v - m) * (v - m)))) : null;
    A.x01 = {
      key, recent, base,
      avg: x01Avg(recent), avgBase: base.length >= 15 ? x01Avg(base) : null, avgAll: x01Avg(X),
      f9: x01F9(recent), rest: rest(recent),
      co: x01Co(recent), coAtt: recent.reduce((a, l) => a + (l.co || 0), 0), coBase: base.length >= 15 ? x01Co(base) : null,
      win: recent.filter((l) => l.won).length / recent.length,
      cv: sd != null && m ? sd / m : null,
      wonDarts: mean(recent.filter((l) => l.won).map((l) => l.darts)),
    };
    // 100+ na leg (moduł profilu)
    const P = inKey(xp).filter((l) => l.t100 != null);
    const pr = P.filter((l) => new Date(l.at) >= r0);
    A.x01.t100 = pr.length >= 10 ? pr.reduce((a, l) => a + l.t100, 0) / pr.length : null;
    A.x01.t180 = pr.length >= 10 ? pr.reduce((a, l) => a + (l.t180 || 0), 0) : null;

    // sesje X01: zmęczenie (1. połowa vs 2. połowa) i rozgrzewka (2 pierwsze legi vs reszta)
    const xsess = x01Sessions(X).filter((s) => now - new Date(s.at) < 90 * 86400000).slice(-20);
    const fat = [], warm = [], sizes = [];
    for (const s of xsess) {
      const L = s.legs.filter((l) => l.darts >= 9);
      sizes.push(s.legs.length);
      if (L.length >= 6) { const h = Math.floor(L.length / 2); fat.push(x01Avg(L.slice(0, h)) - x01Avg(L.slice(h))); }
      if (L.length >= 5) warm.push(x01Avg(L.slice(2)) - x01Avg(L.slice(0, 2)));
    }
    A.x01.fatigue = fat.length >= 3 ? { d: mean(fat), n: fat.length, med: sizes.slice().sort((a, b) => a - b)[Math.floor(sizes.length / 2)] } : null;
    A.x01.warm = warm.length >= 3 ? { d: mean(warm), n: warm.length } : null;
    // tygodnie (ostatnie 16): średnia i checkout – wykres postępów na pełnym ekranie
    const wk = {};
    for (const l of X) {
      const d = new Date(l.at), mon = new Date(d); mon.setHours(0, 0, 0, 0); mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
      if (now - mon > 16 * 7 * 86400000) continue;
      (wk[mon.getTime()] = wk[mon.getTime()] || []).push(l);
    }
    A.x01.weeks = Object.keys(wk).map(Number).sort((a, b) => a - b).map((t) => ({ at: new Date(t).toISOString(), n: wk[t].length, avg: x01Avg(wk[t]), co: x01Co(wk[t]) }));
    const lastS = x01Sessions(X).pop();
    A.x01.lastSession = lastS ? { at: lastS.at, n: lastS.legs.length, won: lastS.legs.filter((l) => l.won).length, avg: x01Avg(lastS.legs), co: x01Co(lastS.legs) } : null;
    const prevS = x01Sessions(X).slice(0, -1);
    A.x01.bestSession = prevS.length >= 5 ? Math.max(...prevS.map((s) => x01Avg(s.legs) || 0)) : null;

    // boty (moduł rywali): poziom najczęściej grany w ostatnich 60 dniach
    const bots = {};
    for (const m of mm('x01bots')) {
      const d = m.data;
      if (d.opp !== 'bot' || d.key !== key || now - new Date(m.finishedAt) > 60 * 86400000) continue;
      const b = bots[d.ppr] || (bots[d.ppr] = { ppr: d.ppr, lw: 0, lt: 0 });
      b.lw += d.lw; b.lt += d.lt;
    }
    const main = Object.values(bots).filter((b) => b.lt >= 10).sort((a, b) => b.lt - a.lt)[0];
    A.x01.bot = main ? { ppr: main.ppr, rate: main.lw / main.lt, lt: main.lt } : null;

    // finisze i próby na double (X01, ostatnie 90 dni)
    const C = inKey(xc).filter((l) => now - new Date(l.at) < 90 * 86400000);
    A.x01.fin = {};
    A.x01.hiCo = null;
    for (const l of C) {
      if (l.fin) A.x01.fin[l.fin] = (A.x01.fin[l.fin] || 0) + 1;
      if (l.finPts && (!A.x01.hiCo || l.finPts > A.x01.hiCo.v)) A.x01.hiCo = { v: l.finPts, at: l.at };
    }
    A.x01.att = {};
    for (const l of C) for (const k of Object.keys(l.att || {})) { const a = A.x01.att[k] || (A.x01.att[k] = [0, 0]); a[0] += l.att[k][0]; a[1] += l.att[k][1]; }
    const allHi = inKey(xc).filter((l) => l.finPts).map((l) => l.finPts);
    A.x01.hiCoEver = allHi.length ? Math.max(...allHi) : null;
  }

  // --- double łącznie: X01 + Bob's 27 (ostatnie 30 legów) ---
  const dbl = {};
  const addD = (k, a, h) => { const x = dbl[k] || (dbl[k] = { a: 0, h: 0, x01: 0 }); x.a += a; x.h += h; };
  if (A.x01) for (const k of Object.keys(A.x01.att)) { addD(k, A.x01.att[k][0], A.x01.att[k][1]); dbl[k].x01 += A.x01.att[k][0]; }
  const bd = [];
  for (const m of mm('bobs27doubles')) for (const l of m.data.legs) bd.push(l);
  bd.sort((a, b) => new Date(a.at) - new Date(b.at));
  for (const l of bd.slice(-30)) for (const [n, h, d] of l.r) addD(n === 25 ? 'DB' : 'D' + n, d, h);
  const dk = Object.keys(dbl).filter((k) => dbl[k].a >= 9);
  const totA = dk.reduce((a, k) => a + dbl[k].a, 0), totH = dk.reduce((a, k) => a + dbl[k].h, 0);
  // ranking z „wygładzeniem” do średniej (mało prób nie robi skrajności)
  const prior = totA ? totH / totA : 0.15;
  const score = (k) => (dbl[k].h + prior * 10) / (dbl[k].a + 10);
  A.dbl = { all: dbl, rate: totA ? totH / totA : null, att: totA, rank: dk.slice().sort((a, b) => score(a) - score(b)) };
  const fins = A.x01 ? Object.keys(A.x01.fin).sort((a, b) => A.x01.fin[b] - A.x01.fin[a]) : [];
  A.dbl.fav = fins[0] || null;
  A.dbl.finTot = fins.reduce((a, k) => a + A.x01.fin[k], 0);

  // --- Bob's 27 ---
  const bl = [];
  for (const m of mm('bobs27')) for (const l of m.data.legs) if (typeof l.score === 'number') bl.push(l);
  bl.sort((a, b) => new Date(a.at) - new Date(b.at));
  if (bl.length) {
    const sc = bl.map((l) => l.score);
    A.bobs = { n: bl.length, last10: mean(sc.slice(-10)), prev10: sc.length >= 20 ? mean(sc.slice(-20, -10)) : null, best: Math.max(...sc), lastAt: bl[bl.length - 1].at,
      bestRecent: bl.filter((l) => coachDaysAgo(l.at, now) < 7).reduce((a, l) => Math.max(a, l.score), -Infinity),
      bestBefore: bl.filter((l) => coachDaysAgo(l.at, now) >= 7).reduce((a, l) => Math.max(a, l.score), -Infinity) };
  }

  // --- Random Checkout: przedziały po 20 ---
  const rl = [];
  for (const m of mm('randomcheckout')) for (const l of m.data.legs) rl.push(l);
  rl.sort((a, b) => new Date(a.at) - new Date(b.at));
  if (rl.length) {
    const rec = rl.slice(-150), by = {};
    const bucket = (t) => { const lo = Math.floor((t - 1) / 20) * 20 + 1; return lo + '–' + (lo + 19); };
    for (const l of rec) { const b = by[bucket(l.t)] || (by[bucket(l.t)] = { n: 0, ok: 0 }); b.n++; if (l.ok) b.ok++; }
    const ok = rec.filter((l) => l.ok).length;
    const ks = Object.keys(by).filter((k) => by[k].n >= 8).sort((a, b) => by[a].ok / by[a].n - by[b].ok / by[b].n);
    A.rc = { n: rl.length, rate: ok / rec.length, by, weak: ks[0] || null };
  }

  // --- celność T20: lotki z ostatnich meczów X01 (lokalny magazyn, bez API) ---
  const xIds = idx.filter((m) => m.variant === 'X01' && m.full).slice(-40).map((m) => m.id);
  const pts = [];
  if (xIds.length) {
    await rawEach(acct, xIds, (s) => { for (const d of x01Darts(s, myPlayerIndex(s))) if (d.rem > 170 && d.coords && d.entry === 'detected' && d.coords.y >= 0) pts.push(d); });
  }
  if (pts.length >= 80) {
    const T = boardTargetXY(20, 3);
    const near = pts.filter((d) => Math.hypot(d.coords.x - T.x, d.coords.y - T.y) * BOARD_MM <= 100);
    const t20 = pts.filter((d) => d.seg.number === 20 && d.seg.multiplier === 3).length;
    const side = pts.filter((d) => d.seg.number === 1 || d.seg.number === 5);
    A.aim = { n: pts.length, dx: (mean(near.map((d) => d.coords.x - T.x)) || 0) * BOARD_MM, dy: (mean(near.map((d) => d.coords.y - T.y)) || 0) * BOARD_MM,
      t20: t20 / pts.length, s1: side.filter((d) => d.seg.number === 1).length / pts.length, s5: side.filter((d) => d.seg.number === 5).length / pts.length };
  }
  A.bench = coachBench(A.x01 ? A.x01.avg : null);
  return A;
}

// ---------- wnioski ----------
// Każdy wniosek: { id, kind: 'problem'|'good'|'info', area, sev (0–1), title, text, facts: [[etykieta, wartość]] }
// Teksty mają kilka wariantów; wybór zależy od ziarna dnia, więc codziennie brzmią trochę inaczej.

function coachFindings(A, rndFor) {
  const out = [];
  const add = (id, kind, area, sev, titles, texts, facts) => {
    const r = rndFor(id);
    out.push({ id, kind, area, sev: Math.max(0, Math.min(1, sev)), title: coachPick(r, titles), text: coachPick(r, texts), facts: facts || [] });
  };
  const X = A.x01, B = A.bench, act = A.act;

  // przerwa w grze
  if (act.idle != null && act.idle >= 7) {
    add('f-comeback', 'problem', 'routine', Math.min(1, 0.5 + act.idle / 30),
      ['Wracamy po przerwie', 'Dawno nie było treningu', act.idle + ' dni bez lotek'],
      ['Ostatnia gra była ' + act.idle + ' dni temu. Pierwsza sesja po przerwie: krócej i spokojniej – rytm wróci szybciej niż forma, więc nie oceniaj się po średniej z dzisiaj.',
        'Po ' + act.idle + ' dniach przerwy ręka potrzebuje kilku sesji, żeby wrócić. Zacznij od 20–30 minut prostych ćwiczeń, bez maratonu.',
        'Przerwa ' + act.idle + ' dni to nic złego, ale lepiej wracać małymi krokami: krótka sesja dziś, kolejna jutro lub pojutrze.'],
      [['Ostatnia gra', act.idle + ' dni temu']]);
  }
  // częstotliwość
  if (act.days28 > 0 && act.days28 <= 6 && (act.idle == null || act.idle < 7)) {
    add('f-freq', 'problem', 'routine', 0.35 + (6 - act.days28) * 0.07,
      ['Rzadkie treningi', 'Za mało dni z lotkami', 'Częściej, a krócej'],
      ['W ostatnich 4 tygodniach grałeś w ' + act.days28 + ' dni. Postęp robi głównie regularność: 4 dni po 30 minut dają więcej niż jeden długi wieczór.',
        act.days28 + ' dni gry w miesiącu to mało, żeby ruch się utrwalił. Spróbuj dorzucić 1–2 krótkie sesje w tygodniu, nawet po 20 minut.',
        'Ręka „pamięta” rzut tylko wtedy, gdy często go powtarza. ' + act.days28 + ' dni w 4 tygodnie – celuj w co najmniej 3 dni w tygodniu.'],
      [['Dni gry (28 dni)', act.days28], ['W tym tygodniu', act.days7]]);
  } else if (act.days28 >= 14) {
    add('f-freq-good', 'good', 'routine', 0.3 + Math.min(0.3, (act.days28 - 14) / 40),
      ['Świetna regularność', 'Grasz regularnie', 'Systematyczność na plus'],
      [act.days28 + ' dni gry w ostatnich 4 tygodniach – to najlepszy fundament postępu.', 'Regularność jest – ' + act.days28 + ' dni w miesiącu. Teraz ważne, żeby treningi były celowane, nie tylko „pogrywanie”.'],
      [['Dni gry (28 dni)', act.days28]]);
  }
  if (act.streak >= 4) {
    add('f-streak', 'good', 'routine', 0.25 + Math.min(0.3, act.streak / 30),
      ['Seria ' + act.streak + ' dni', act.streak + ' dni z rzędu!'],
      ['Grasz ' + act.streak + ' dni z rzędu. Pilnuj tylko, żeby jeden dzień w tygodniu był lżejszy – regeneracja też buduje formę.', 'Seria ' + act.streak + ' dni z rzędu. Dobra robota – krótka sesja też podtrzymuje serię.'],
      [['Seria', act.streak + ' dni']]);
  }
  // długość sesji
  if (act.sessMin != null && act.sess28 >= 3 && act.sessMin > 100) {
    add('f-long', 'problem', 'routine', Math.min(0.8, 0.3 + (act.sessMin - 100) / 150),
      ['Bardzo długie sesje', 'Sesje mogłyby być krótsze', 'Maraton zamiast treningu'],
      ['Typowa sesja trwa u Ciebie ok. ' + Math.round(act.sessMin) + ' min. Koncentracja zwykle siada po 45–60 minutach – lepiej dwie krótsze sesje niż jedna bardzo długa.',
        'Mediana sesji to ' + Math.round(act.sessMin) + ' min. Po godzinie łatwo utrwalać zmęczony, gorszy ruch. Spróbuj podzielić trening albo zrobić 5 minut przerwy co 30–40 minut.'],
      [['Typowa sesja', Math.round(act.sessMin) + ' min']]);
  }
  // formaty
  if (act.mixTot >= 600) {
    const share = (v) => (act.mix[v] || 0) / act.mixTot;
    const x01s = share('X01'), train = share("Bob's 27") + share('Random Checkout') + share('ATC') + share('Shanghai') + share('Count Up') + share('Segment Training');
    if (x01s >= 0.85 && train < 0.1) {
      add('f-mix-x01', 'problem', 'variety', 0.45,
        ['Prawie tylko mecze X01', 'Mało treningu celowanego', 'Same mecze to nie trening'],
        ['W ostatnich 4 tygodniach ' + coachPct(x01s * 100) + ' lotek to X01. Mecz sprawdza formę, ale słabe punkty poprawia trening celowany – np. Bob\'s 27 na double i Random Checkout na kończenie.',
          coachPct(x01s * 100) + ' rzutów to mecze X01. Dorzuć 10–15 minut ćwiczeń na początek każdej sesji – to zwykle szybciej podnosi średnią niż kolejne legi.'],
        [['X01', coachPct(x01s * 100)], ['Trening', coachPct(train * 100)]]);
    } else if (x01s < 0.15 && train > 0.7) {
      add('f-mix-train', 'problem', 'variety', 0.35,
        ['Dużo ćwiczeń, mało meczów', 'Sprawdź formę w meczu'],
        ['Większość lotek to ćwiczenia (' + coachPct(train * 100) + '). Wpleć mecze X01 z botem – dopiero pod presją wyniku widać, co z treningu naprawdę działa.',
          'Trening celowany jest, ale meczów prawie brak (' + coachPct(x01s * 100) + ' X01). 3–5 legów z botem na koniec sesji uczy kończenia „na serio”.'],
        [['X01', coachPct(x01s * 100)], ['Trening', coachPct(train * 100)]]);
    }
  }

  if (X && X.recent.length >= 10) {
    // trend średniej
    if (X.avgBase != null) {
      const d = X.avg - X.avgBase;
      if (d <= -1.5) add('f-trend-down', 'problem', 'consistency', Math.min(0.9, 0.3 + -d / 8),
        ['Średnia ostatnio spadła', 'Forma lekko w dół', 'Gorszy okres'],
        ['Ostatnie legi: średnia ' + coachF(X.avg) + ', wcześniej ' + coachF(X.avgBase) + '. Takie dołki są normalne – często pomagają krótsze, bardziej skupione sesje i powrót do prostych ćwiczeń na T20.',
          'Średnia ' + coachF(X.avg) + ' wobec ' + coachF(X.avgBase) + ' wcześniej. Zanim zmienisz coś w rzucie, sprawdź zmęczenie i długość sesji – to najczęstsza przyczyna spadków.'],
        [['Teraz', coachF(X.avg)], ['Wcześniej', coachF(X.avgBase)]]);
      else if (d >= 1.5) add('f-trend-up', 'good', 'scoring', Math.min(0.8, 0.3 + d / 8),
        ['Średnia rośnie', 'Idzie w górę!', 'Forma rośnie'],
        ['Średnia ' + coachF(X.avg) + ' – o ' + coachF(d) + ' więcej niż wcześniej (' + coachF(X.avgBase) + '). Trzymaj obecny rytm treningów.',
          'Ostatnie legi: ' + coachF(X.avg) + ' (wcześniej ' + coachF(X.avgBase) + '). Widać, że trening działa – teraz utrwalaj, nie zmieniaj wszystkiego naraz.'],
        [['Teraz', coachF(X.avg)], ['Wcześniej', coachF(X.avgBase)]]);
    }
    // checkout vs norma
    if (X.co != null && X.coAtt >= 25 && B) {
      const ratio = X.co / B.co;
      if (ratio < 0.85) add('f-co-low', 'problem', 'doubles', Math.min(1, 0.45 + (0.85 - ratio)),
        ['Checkout poniżej Twojego poziomu', 'Tracisz legi na doublach', 'Kończenie hamuje wyniki'],
        ['Checkout ' + coachPct(X.co) + ' przy średniej ' + coachF(X.avg) + '. Gracze z taką średnią kończą zwykle ok. ' + coachPct(B.co) + '. Tu jest najszybszy zysk: każdy trafiony double wcześniej to wygrany leg.',
          'Punktujesz na ' + coachF(X.avg) + ', ale double wchodzą w ' + coachPct(X.co) + ' (orientacyjnie typowo ' + coachPct(B.co) + '). Więcej czasu na double = więcej wygranych legów bez zmiany średniej.',
          'Średnia mówi „' + B.label + '”, checkout ' + coachPct(X.co) + ' mówi, że legi uciekają na końcu. Na najbliższe dni priorytet: double.'],
        [['Checkout', coachPct(X.co)], ['Typowo', '~' + coachPct(B.co)], ['Lotki w double', X.coAtt]]);
      else if (ratio > 1.15) add('f-co-good', 'good', 'doubles', 0.3 + Math.min(0.4, ratio - 1.15),
        ['Mocny checkout', 'Double to Twoja broń'],
        ['Checkout ' + coachPct(X.co) + ' – powyżej typowego dla średniej ' + coachF(X.avg) + ' (~' + coachPct(B.co) + '). Teraz zyskasz najwięcej na punktowaniu.',
          'Kończysz lepiej niż większość graczy z Twoją średnią (' + coachPct(X.co) + ' vs ~' + coachPct(B.co) + '). Warto przesunąć akcent treningu na T20 i 100+.'],
        [['Checkout', coachPct(X.co)], ['Typowo', '~' + coachPct(B.co)]]);
    }
    // punktowanie: 100+ na leg
    if (X.t100 != null && B) {
      const ratio = X.t100 / Math.max(0.05, B.t100);
      if (ratio < 0.8 && B.t100 >= 0.3) add('f-t100-low', 'problem', 'scoring', Math.min(0.8, 0.35 + (0.8 - ratio)),
        ['Mało wysokich tur', 'Brakuje 100+', 'Punktowanie do podciągnięcia'],
        ['Masz ' + coachF(X.t100, 2) + ' tur 100+ na leg, przy średniej ' + coachF(X.avg) + ' typowo ok. ' + coachF(B.t100, 2) + '. Wysokie tury skracają legi bardziej niż cokolwiek innego.',
          coachF(X.t100, 2) + ' tur 100+ na leg to mniej niż zwykle przy Twojej średniej. Ćwicz serie na T20 z liczeniem punktów – grupowanie lotek przyjdzie z powtórzeń.'],
        [['100+ na leg', coachF(X.t100, 2)], ['Typowo', '~' + coachF(B.t100, 2)]]);
    }
    // first 9 vs reszta lega
    if (X.f9 != null && X.rest != null) {
      const gap = X.f9 - X.rest, lim = Math.max(15, X.f9 * 0.35);
      if (gap > lim) add('f-f9gap', 'problem', 'checkout', Math.min(0.8, 0.3 + (gap - lim) / 20),
        ['Leg „siada” po początku', 'Słabszy środek i koniec lega', 'Dobry start, gorszy finisz'],
        ['First 9: ' + coachF(X.f9) + ', potem tylko ' + coachF(X.rest) + '. Dużo lotek ucieka między 170 a doublem – ćwicz ustawianie (zostawianie 32, 40, 36) zamiast rzucania „na T20 do końca”.',
          'Początek lega mocny (' + coachF(X.f9) + '), reszta ' + coachF(X.rest) + '. Zwykle to sygnał, że brakuje planu na zejście: znaj drogi 41–100 i zostawiaj sobie parzyste double.'],
        [['First 9', coachF(X.f9)], ['Po 9 lotkach', coachF(X.rest)]]);
    }
    // zmęczenie w sesji
    if (X.fatigue && X.fatigue.d >= 2.5) {
      const keep = Math.max(4, Math.round(X.fatigue.med / 2) + 1);
      add('f-fatigue', 'problem', 'stamina', Math.min(0.85, 0.3 + X.fatigue.d / 10),
        ['Forma spada w trakcie sesji', 'Zmęczenie pod koniec', 'Druga połowa sesji słabsza'],
        ['W dłuższych sesjach druga połowa legów jest średnio o ' + coachF(X.fatigue.d) + ' pkt słabsza niż pierwsza. Spróbuj kończyć po ok. ' + keep + ' legach albo zrób przerwę w połowie.',
          'Średnio tracisz ' + coachF(X.fatigue.d) + ' pkt średniej w drugiej połowie sesji. Lepiej skończyć, póki rzut jest dobry – zmęczony ruch też się utrwala.'],
        [['Spadek', '−' + coachF(X.fatigue.d)], ['Sesji', X.fatigue.n]]);
    }
    // rozgrzewka
    if (X.warm && X.warm.d >= 4) {
      add('f-warmup', 'problem', 'warmup', Math.min(0.75, 0.25 + X.warm.d / 15),
        ['Zimny start', 'Pierwsze legi słabsze', 'Potrzebujesz rozgrzewki'],
        ['Dwa pierwsze legi sesji są średnio o ' + coachF(X.warm.d) + ' pkt słabsze niż kolejne. 5–10 minut rozgrzewki przed meczem zwykle to wyrównuje.',
          'Rozkręcasz się dopiero po 2 legach (−' + coachF(X.warm.d) + ' na starcie). Zrób krótką, stałą rozgrzewkę – za każdym razem tę samą.'],
        [['Start sesji', '−' + coachF(X.warm.d)]]);
    }
    // równość
    if (X.cv != null && X.cv > 0.3) {
      add('f-consistency', 'problem', 'consistency', Math.min(0.6, 0.2 + (X.cv - 0.3) * 2),
        ['Duże wahania między legami', 'Nierówne legi'],
        ['Legi bardzo się różnią (rozrzut ok. ' + coachPct(X.cv * 100) + ' średniej). Pomaga stała rutyna przed każdą turą: ta sama postawa, oddech, rytm.',
          'Raz świetny leg, raz bardzo słaby – rozrzut ok. ' + coachPct(X.cv * 100) + '. Zwolnij i trzymaj ten sam rytm rzutu, zamiast „gonić” po złej turze.'],
        [['Rozrzut', coachPct(X.cv * 100)]]);
    }
    // rekordy
    if (X.lastSession && X.bestSession != null && X.lastSession.avg > X.bestSession && coachDaysAgo(X.lastSession.at, A.now) < 7) {
      add('f-rec-session', 'good', 'scoring', 0.8,
        ['Rekordowa sesja!', 'Nowy rekord sesji'],
        ['Ostatnia sesja ' + coachF(X.lastSession.avg) + ' to Twoja najlepsza średnia sesji. Zapamiętaj, co wtedy działało (pora dnia, rozgrzewka, długość).',
          'Rekord: ' + coachF(X.lastSession.avg) + ' w ostatniej sesji. Świetnie – teraz chodzi o to, żeby takie sesje się powtarzały.'],
        [['Sesja', coachF(X.lastSession.avg)]]);
    }
  }
  // najsłabszy double
  if (A.dbl.rank.length >= 3 && A.dbl.rate != null) {
    const w = A.dbl.rank[0], d = A.dbl.all[w], r = d.h / d.a;
    if (r < A.dbl.rate * 0.75 && d.a >= 12) {
      add('f-weak-double', 'problem', 'doubles', Math.min(0.85, 0.35 + (A.dbl.rate - r) * 2 + Math.min(0.2, d.a / 200)),
        ['Najsłabszy double: ' + coachDartName(w), coachDartName(w) + ' do poprawy', 'Słaby punkt: ' + coachDartName(w)],
        [coachDartName(w) + ': ' + coachPct(r * 100) + ' trafień (' + d.h + '/' + d.a + '), przy Twojej średniej na doublach ' + coachPct(A.dbl.rate * 100) + '. Kilka minut celowanego treningu na tym polu szybko się zwraca.',
          'Na ' + coachDartName(w) + ' trafiasz ' + coachPct(r * 100) + ' (' + d.h + '/' + d.a + ' lotek z X01 i Bob\'s 27). To wyraźnie gorzej niż na innych doublach (' + coachPct(A.dbl.rate * 100) + ').'],
        [[coachDartName(w), coachPct(r * 100)], ['Średnio double', coachPct(A.dbl.rate * 100)]]);
    }
  }
  // na jakich doublach kończysz (ustawka)
  if (A.dbl.finTot >= 25) {
    const good = ['D20', 'D16', 'D8', 'D10', 'D12', 'D18', 'D4'];
    const share = good.reduce((a, k) => a + (A.x01.fin[k] || 0), 0) / A.dbl.finTot;
    if (share < 0.5) add('f-leaves', 'problem', 'checkout', 0.45,
      ['Kończysz na „niewygodnych” doublach', 'Popraw ustawkę'],
      ['Tylko ' + coachPct(share * 100) + ' legów kończysz na D20, D16, D8, D10, D12, D18 lub D4. Te double po pudle w pojedyncze pole zostawiają kolejny double – warto je sobie celowo zostawiać.',
        'Często kończysz na doublach, które źle się „dzielą” (np. nieparzyste). Ustawiaj się na D16, D20 lub D8 – pudło w single zostawia wtedy następny double.'],
      [['Dobre double', coachPct(share * 100)], ['Najczęściej', coachDartName(A.dbl.fav)]]);
  }
  // poziom bota
  if (X && X.bot) {
    const b = X.bot;
    if (b.rate >= 0.7) add('f-bot-easy', 'info', 'variety', 0.4, ['Bot ' + b.ppr + ' jest za łatwy', 'Czas na mocniejszego bota'],
      ['Z botem ' + b.ppr + ' wygrywasz ' + coachPct(b.rate * 100) + ' legów (' + b.lt + ' legów). Podnieś poziom o 5 – trening jest najlepszy, gdy wygrywasz ok. połowę.',
        coachPct(b.rate * 100) + ' wygranych legów z botem ' + b.ppr + '. Łatwe zwycięstwa nie uczą kończenia pod presją – spróbuj bota ' + (b.ppr + 5) + '.'],
      [['Bot ' + b.ppr, coachPct(b.rate * 100)]]);
    else if (b.rate <= 0.3) add('f-bot-hard', 'info', 'mental', 0.4, ['Bot ' + b.ppr + ' jest za mocny', 'Zejdź poziom niżej'],
      ['Z botem ' + b.ppr + ' wygrywasz ' + coachPct(b.rate * 100) + ' legów. Ciągłe przegrywanie zabiera pewność siebie – bot ' + Math.max(20, b.ppr - 5) + ' da wyrównane mecze.',
        'Tylko ' + coachPct(b.rate * 100) + ' wygranych z botem ' + b.ppr + '. Graj z takim, z którym wygrywasz 40–60% – wtedy każdy double „coś znaczy”.'],
      [['Bot ' + b.ppr, coachPct(b.rate * 100)]]);
  }
  // Bob's 27
  if (A.bobs && A.bobs.n >= 5) {
    if (A.bobs.prev10 != null) {
      const d = A.bobs.last10 - A.bobs.prev10;
      if (d >= 10) add('f-bobs-up', 'good', 'bobs', Math.min(0.7, 0.3 + d / 100), ['Bob\'s 27 w górę', 'Double coraz lepsze'],
        ['Średnia z 10 ostatnich Bob\'s 27: ' + Math.round(A.bobs.last10) + ' (wcześniej ' + Math.round(A.bobs.prev10) + '). Double idą do przodu.', 'Bob\'s 27 rośnie: ' + Math.round(A.bobs.prev10) + ' → ' + Math.round(A.bobs.last10) + '. Tak trzymaj.'],
        [['Ost. 10', Math.round(A.bobs.last10)], ['Wcześniej', Math.round(A.bobs.prev10)]]);
      else if (d <= -15) add('f-bobs-down', 'problem', 'bobs', Math.min(0.6, 0.25 + -d / 120), ['Bob\'s 27 słabiej', 'Spadek w Bob\'s 27'],
        ['Ostatnie 10 Bob\'s 27: średnio ' + Math.round(A.bobs.last10) + ', wcześniej ' + Math.round(A.bobs.prev10) + '. Sprawdź, czy nie grasz go „na szybko” na koniec zmęczonej sesji.', 'Wynik Bob\'s 27 spadł z ' + Math.round(A.bobs.prev10) + ' do ' + Math.round(A.bobs.last10) + '. Graj go na początku sesji, na świeżo.'],
        [['Ost. 10', Math.round(A.bobs.last10)], ['Wcześniej', Math.round(A.bobs.prev10)]]);
    }
    if (A.bobs.bestRecent > A.bobs.bestBefore && A.bobs.bestBefore > -Infinity) add('f-bobs-rec', 'good', 'bobs', 0.75, ['Rekord w Bob\'s 27!'],
      ['Nowy rekord Bob\'s 27: ' + A.bobs.bestRecent + ' (poprzedni ' + A.bobs.bestBefore + '). Gratulacje!'], [['Rekord', A.bobs.bestRecent]]);
    if (coachDaysAgo(A.bobs.lastAt, A.now) > 21 && A.dbl.rate != null) add('f-bobs-old', 'info', 'bobs', 0.3, ['Dawno nie było Bob\'s 27'],
      ['Ostatni Bob\'s 27 był ' + coachDaysAgo(A.bobs.lastAt, A.now) + ' dni temu. To najlepszy test wszystkich doubli naraz – raz w tygodniu wystarczy, żeby widzieć postęp.'], []);
  } else if (A.n.x01 >= 50 && !A.bobs) {
    add('f-bobs-none', 'info', 'variety', 0.35, ['Spróbuj Bob\'s 27', 'Mierz double w Bob\'s 27'],
      ['Nie widzę ani jednego Bob\'s 27. To prosta gra na wszystkie double po kolei – świetny pomiar postępu i trening pod presją wyniku.',
        'Bob\'s 27 to najprostszy sposób, żeby zmierzyć double. Zagraj raz w tygodniu – trener pokaże wtedy, które pola są najsłabsze.'], []);
  }
  // Random Checkout
  if (A.rc && A.rc.weak) {
    const w = A.rc.by[A.rc.weak], r = w.ok / w.n;
    if (r < A.rc.rate - 0.12) add('f-rc-weak', 'problem', 'checkout', Math.min(0.7, 0.3 + (A.rc.rate - r)),
      ['Najtrudniejsze checkouty: ' + A.rc.weak, 'Słaby przedział ' + A.rc.weak],
      ['W Random Checkout przedział ' + A.rc.weak + ' wchodzi w ' + coachPct(r * 100) + ' (ogółem ' + coachPct(A.rc.rate * 100) + '). Ustaw sobie ten zakres w grze i powtarzaj drogi zamknięć.',
        'Checkouty ' + A.rc.weak + ': ' + coachPct(r * 100) + ' udanych wobec ' + coachPct(A.rc.rate * 100) + ' średnio. Znajomość drogi to połowa sukcesu – przećwicz je na sucho i w grze.'],
      [[A.rc.weak, coachPct(r * 100)], ['Ogółem', coachPct(A.rc.rate * 100)]]);
  }
  // celność T20
  if (A.aim) {
    const ax = Math.abs(A.aim.dx), ay = Math.abs(A.aim.dy);
    if (ax >= 6 || ay >= 9) {
      const dir = [ax >= 6 ? (A.aim.dx > 0 ? 'w prawo' : 'w lewo') : null, ay >= 9 ? (A.aim.dy > 0 ? 'w górę' : 'w dół') : null].filter(Boolean).join(' i ');
      add('f-aim', 'problem', 'technique', Math.min(0.6, 0.25 + Math.max(ax / 30, ay / 40)),
        ['Lotki uciekają ' + dir, 'Stałe przesunięcie ' + dir],
        ['Na T20 lotki lądują średnio ' + coachF(A.aim.dx, 0) + ' mm w poziomie i ' + coachF(A.aim.dy, 0) + ' mm w pionie od środka pola (' + A.aim.n + ' lotek). Stałe przesunięcie to zwykle ustawienie ciała lub łokcia, nie „pech”.',
          'Mapa rzutów pokazuje przesunięcie ' + dir + ' (' + coachF(Math.hypot(A.aim.dx, A.aim.dy), 0) + ' mm). Sprawdź, czy stopa i łokieć są w jednej linii z T20, zanim zaczniesz poprawiać sam rzut.'],
        [['Poziomo', coachF(A.aim.dx, 0) + ' mm'], ['Pionowo', coachF(A.aim.dy, 0) + ' mm']]);
    }
    if (A.aim.s1 + A.aim.s5 > 0.3 && A.aim.t20 < 0.12) add('f-t19', 'info', 'scoring', 0.3, ['Rozważ T19 przy złym dniu'],
      ['Ponad ' + coachPct((A.aim.s1 + A.aim.s5) * 100) + ' lotek w okolicy T20 ląduje w 1 lub 5. W dniu, gdy grupowanie nie wychodzi, spróbuj T19 – sąsiedzi (7 i 3) karzą mniej.'], []);
  }
  if (!A.n.x01 && !A.bobs && !A.rc) add('f-nodata', 'info', 'routine', 0.5, ['Za mało danych'],
    ['Trener potrzebuje kilku meczów X01, Bob\'s 27 albo Random Checkout. Zagraj kilka legów i kliknij „Odśwież”.'], []);
  return out;
}

// ---------- plan dnia ----------

/** Wybiera cel dnia, ćwiczenia, poradę i hasło; zapisuje wybór w meta 'coach' (rotacja i „od ostatniej wizyty”). */
async function coachPlanDay(acct, A) {
  const meta = (await rawGetMeta(acct, 'coach').catch(() => null)) || { k: 'coach', days: {} };
  const days = meta.days || {};
  const seed = acct + '|' + A.day;
  const rndFor = (k) => coachRng(seed + '|' + k);
  const F = coachFindings(A, rndFor);
  const recentDays = Object.keys(days).filter((d) => d < A.day).sort().slice(-30);
  const used = (k, n) => new Set(recentDays.slice(-n).flatMap((d) => [].concat(days[d][k] || [])));
  const yesterdayFocus = recentDays.length ? days[recentDays[recentDays.length - 1]].focus : null;
  const today = days[A.day];

  // cel dnia: najważniejsze problemy, z rotacją (wczorajszy cel i dawno pokazywane obszary)
  const problems = F.filter((f) => f.kind === 'problem').sort((a, b) => b.sev - a.sev);
  let focus = today && problems.find((f) => f.id === today.focus);
  if (!focus && problems.length) {
    const top = problems.filter((f) => f.sev >= problems[0].sev - 0.25).slice(0, 3);
    const r = rndFor('focus');
    focus = coachWeighted(r, top.map((f) => ({ f, w: f.sev * (f.id === yesterdayFocus ? 0.45 : 1) * (0.85 + r() * 0.3) }))).f;
  }

  // placeholdery do ćwiczeń
  const X = A.x01;
  const P = {
    D: A.dbl.rank[0] ? coachDartName(A.dbl.rank[0]) : null,
    D2: A.dbl.rank[1] ? coachDartName(A.dbl.rank[1]) : null,
    Dfav: A.dbl.fav ? coachDartName(A.dbl.fav) : null,
    T: A.aim && A.aim.t20 < 0.12 && A.aim.s1 + A.aim.s5 > 0.3 ? 'T19' : 'T20',
    avg: X && X.avg ? String(Math.round(X.avg)) : null,
    bot: X && X.bot ? String(X.bot.rate >= 0.7 ? X.bot.ppr + 5 : X.bot.rate <= 0.3 ? Math.max(20, X.bot.ppr - 5) : X.bot.ppr)
      : X && X.avg ? String(Math.max(20, Math.min(120, Math.round(X.avg / 5) * 5))) : null,
    rc: A.rc && A.rc.weak ? A.rc.weak : null,
  };
  const fill = (s) => (s == null ? null : String(s).replace(/\{(\w+)\}/g, (m, k) => (P[k] != null ? P[k] : m)));
  const avg = X && X.avg ? X.avg : 35;
  const okDrill = (d) => (!d.needs || d.needs.every((k) => P[k] != null)) && (!d.avg || (avg >= d.avg[0] && avg <= d.avg[1]));
  const usedDr = used('drills', 6);
  const pickDrill = (areas, key, avoid, maxMin) => {
    const r = rndFor('drill|' + key);
    const pool = COACH_DRILLS.filter((d) => okDrill(d) && d.area.some((a) => areas.indexOf(a) >= 0) && !avoid.has(d.id) && (!d.min || d.min <= maxMin + 5));
    if (!pool.length) return null;
    const fresh = pool.filter((d) => !usedDr.has(d.id));
    return coachPick(r, fresh.length ? fresh : pool);
  };

  // czas: typowa sesja (20–45 min), comeback = krócej
  const comeback = F.some((f) => f.id === 'f-comeback');
  const total = comeback ? 20 : Math.max(20, Math.min(45, Math.round((A.act.sessMin || 30) / 5) * 5));
  const slot = [0.2, 0.45, 0.35].map((u) => Math.max(5, Math.round((total * u) / 5) * 5));
  // obszar „rutyna” (przerwy, częstotliwość) ćwiczy się po prostu dobrym, krótkim treningiem
  const drillAreas = (f) => (f.area === 'routine' ? ['scoring', 'doubles', 'technique'] : f.area === 'variety' ? ['bobs', 'checkout', 'doubles'] : [f.area]);
  let drills;
  if (today && today.drills && today.drills.every((id) => COACH_DRILLS.some((d) => d.id === id))) {
    drills = today.drills.map((id) => COACH_DRILLS.find((d) => d.id === id));
  } else {
    const taken = new Set();
    const take = (areas, key, i) => { const d = pickDrill(areas, key, taken, slot[i]) || pickDrill(areas, key, taken, 99); if (d) taken.add(d.id); return d; };
    const second = problems.find((f) => focus && f.area !== focus.area);
    drills = [
      take(['warmup', 'technique'], 'warm', 0),
      take(focus ? drillAreas(focus) : ['doubles', 'scoring'], 'focus', 1),
      take(second ? drillAreas(second) : focus && focus.area === 'doubles' ? ['scoring'] : ['doubles', 'checkout'], 'second', 2),
    ].filter(Boolean);
  }
  const parts = drills.length === 3 ? [0.2, 0.45, 0.35] : drills.length === 2 ? [0.3, 0.7] : [1];
  const steps = drills.map((d, i) => ({ d, min: Math.max(5, Math.round((total * parts[i]) / 5) * 5), how: fill(d.how), goal: fill(d.goal), app: fill(d.app) }));
  if (X && X.avg && !comeback) steps.push({ game: true, min: 10, how: 'Na koniec 3 legi ' + (X.key ? X.key.split(' · ')[0] : '501') + ' z botem ' + P.bot + ' – sprawdź pod presją to, co ćwiczyłeś.' });

  // porada dnia (nie powtarzaj przez ~30 dni; preferuj obszar celu dnia)
  const usedTips = used('tip', 30);
  const rt = rndFor('tip');
  const tipPool = COACH_TIPS.filter((t) => !usedTips.has(t.id));
  const pool = tipPool.length ? tipPool : COACH_TIPS;
  const near = focus ? pool.filter((t) => t.area.indexOf(focus.area) >= 0) : [];
  const tip = (today && COACH_TIPS.find((t) => t.id === today.tip)) || (near.length && rt() < 0.6 ? coachPick(rt, near) : coachPick(rt, pool));
  const opener = coachPick(rndFor('open'), COACH_OPENERS);

  // droga dnia: wartość z najsłabszego przedziału RC albo losowa z tabeli
  const rc = rndFor('co');
  const coKeys = Object.keys(COACH_CHECKOUTS).map(Number);
  let coPool = coKeys;
  if (A.rc && A.rc.weak) { const [lo, hi] = A.rc.weak.split('–').map(Number); const f = coKeys.filter((k) => k >= lo && k <= hi); if (f.length) coPool = f; }
  const coVal = coachPick(rc, coPool);

  // „od ostatniej wizyty”
  const snap = { at: A.now.toISOString(), x01: A.n.x01, avg: X ? X.avg : null, co: X ? X.co : null, dbl: A.dbl.rate, bobs: A.bobs ? A.bobs.last10 : null, idx: A.n.idx };
  const prevDay = recentDays.slice().reverse().find((d) => days[d].snap);
  const prev = prevDay ? days[prevDay].snap : null;

  // zapis (tylko gdy coś się zmieniło); historia max 40 dni
  const entry = { focus: focus ? focus.id : null, drills: drills.map((d) => d.id), tip: tip ? tip.id : null, snap };
  days[A.day] = entry;
  for (const d of Object.keys(days).sort().slice(0, -40)) delete days[d];
  try { if (accountId === acct) await rawTx(await rawDb(acct), ['meta'], 'readwrite', (tx) => tx.objectStore('meta').put({ k: 'coach', days })); } catch (e) { /* tylko wygoda */ }

  return { F, focus, steps, total, tip, opener, co: { v: coVal, route: COACH_CHECKOUTS[coVal] }, prev, prevDay, snap };
}

// ---------- widok ----------

function coachHtml(A, V, wide) {
  const X = A.x01;
  const box = (inner, span) => '<div' + (span ? ' class="' + span + '"' : '') + ' style="margin:10px 0;padding-top:8px;border-top:1px solid #333">' + inner + '</div>';
  const head = (t) => '<div style="margin-top:8px;padding-top:8px;border-top:1px solid #333;font-size:12px;color:#9ca3af">' + t + '</div>';
  const facts = (f) => (f.facts.length ? '<div>' + f.facts.map(([l, v]) => esc(l) + ': <b>' + esc(v) + '</b>').join(' · ') + '</div>' : '');
  let html = '';

  // powitanie + krótko o ostatnich grach
  const ls = X && X.lastSession;
  const when = A.act.idle == null ? '' : A.act.idle === 0 ? 'dziś' : A.act.idle === 1 ? 'wczoraj' : A.act.idle + ' dni temu';
  html += box('<div class="ads-hello">' + coachArt(A, V) + '<div><div style="font-size:15px;font-weight:600">' + esc(V.opener) + '</div>' +
    (A.act.lastAt ? '<div style="margin-top:4px;color:#9ca3af;font-size:12px">Ostatnia gra ' + when + ' · w tym tygodniu ' + A.act.days7 + ' ' + (A.act.days7 === 1 ? 'dzień' : 'dni') + ' z grą' + (A.act.streak >= 2 ? ' · seria ' + A.act.streak + ' dni' : '') + '</div>' : '') +
    (ls ? '<div style="margin-top:6px">Ostatnia sesja X01: <b>' + coachF(ls.avg) + '</b> śr. · <b>' + ls.won + '/' + ls.n + '</b> legów · CO <b>' + coachPct(ls.co) + '</b></div>' : '') + '</div>' + (wide ? '<!--ads-hello-side-->' : '') + '</div>', wide ? 'ads-span' : '');

  // cel dnia
  if (V.focus) {
    html += box('<div class="ads-eyebrow ads-is-goal">' + icon('logo', 15) + 'CEL NA DZIŚ</div>' +
      '<div style="font-size:15px;font-weight:600;margin-top:2px">' + esc(V.focus.title) + '</div>' +
      '<div style="margin-top:4px">' + esc(V.focus.text) + '</div>' + facts(V.focus));
  }

  // plan
  if (V.steps.length) {
    html += head('Plan na dziś (~' + V.steps.reduce((a, s) => a + s.min, 0) + ' min):') +
      V.steps.map((s, i) => '<div class="ads-step"><span class="ads-stepn">' + (i + 1) + '</span><div><b>' + esc(s.game ? 'Mecz kontrolny' : s.d.name) + '</b> <span style="color:#9ca3af">· ' + s.min + ' min</span>' +
        '<small>' + esc(s.how) + '</small>' + (s.goal ? '<small class="ads-hint">' + icon('logo', 13) + esc(s.goal) + '</small>' : '') + (s.app ? '<small class="ads-hint">' + icon('play', 13) + esc(s.app) + '</small>' : '') + '</div></div>').join('');
  }

  // pozostałe wnioski
  const kindIcon = (f) => (f.kind === 'good' ? uiBadge('check', 'good') : f.kind === 'info' ? uiBadge('bulb', 'info') : uiBadge('warn', 'warn'));
  const others = V.F.filter((f) => f !== V.focus).sort((a, b) => (a.kind === 'good') - (b.kind === 'good') || b.sev - a.sev).slice(0, 6);
  if (others.length) {
    html += head('Co jeszcze widzę:') +
      others.map((f) => '<div class="ads-note-row"><span>' + kindIcon(f) + '</span><div><b>' + esc(f.title) + '</b><small>' + esc(f.text) + '</small></div></div>').join('');
  }

  // od ostatniej wizyty
  const P = V.prev;
  if (P) {
    const d = (a, b, n, lower) => (a == null || b == null ? '' : ' ' + uiDelta(a - b, n == null ? 1 : n, lower));
    const ago = coachDaysAgo(V.prevDay + 'T12:00:00', A.now);
    const rows = [];
    if (A.n.x01 - P.x01 > 0) rows.push('Nowe legi X01: <b>' + (A.n.x01 - P.x01) + '</b>');
    if (X && X.avg != null && P.avg != null) rows.push('Średnia: <b>' + coachF(X.avg) + '</b>' + d(X.avg, P.avg));
    if (X && X.co != null && P.co != null) rows.push('Checkout: <b>' + coachPct(X.co) + '</b>' + d(X.co, P.co));
    if (A.dbl.rate != null && P.dbl != null) rows.push('Double: <b>' + coachPct(A.dbl.rate * 100) + '</b>' + d(A.dbl.rate * 100, P.dbl * 100));
    if (rows.length) html += head('Od ostatniej wizyty (' + (ago === 1 ? 'wczoraj' : ago + ' dni temu') + '):') + '<div style="font-size:12px">' + rows.join(' · ') + '</div>';
  }

  // wiedza na dziś
  if (V.tip || V.co.route) {
    html += box('<div class="ads-eyebrow ads-is-tip">' + icon('bulb', 15) + 'WIEDZA NA DZIŚ</div>' +
      (V.tip ? '<div style="margin-top:4px">' + esc(V.tip.text) + '</div>' : '') +
      (V.co.route ? '<div class="ads-route"><span>Droga dnia</span><b class="n">' + V.co.v + '</b>' + String(V.co.route).split(' ').map((x) => '<b>' + esc(x) + '</b>').join(icon('next', 12)) + '</div>' : ''));
  }

  // pełny ekran: postępy tydzień po tygodniu
  if (wide && X && X.weeks.length >= 3) {
    const pts = (k) => X.weeks.filter((w) => w[k] != null).map((w) => ({ v: Math.round(w[k] * 10) / 10, at: w.at }));
    html += uiCard('Postępy – ostatnie tygodnie', 'other',
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px">' +
      '<div><div style="font-size:12px;color:#9ca3af">Średnia X01 w tygodniu</div>' + lineChart(pts('avg'), { roll: 3, best: 'max', width: 420, height: 170, labels: { value: 'średnia tygodnia', roll: 'średnia z 3 tyg.', best: 'najlepszy' } }) + '</div>' +
      '<div><div style="font-size:12px;color:#9ca3af">Checkout % w tygodniu</div>' + lineChart(pts('co'), { roll: 3, best: 'max', width: 420, height: 170, fmtValue: (v) => v + '%', labels: { value: 'CO% tygodnia', roll: 'średnia z 3 tyg.', best: 'najlepszy' } }) + '</div>' +
      '</div>', 'ads-span2');
  }

  // raport dla AI + podstawa (pełny ekran: w pasku powitania, żeby nie zostawała samotna karta)
  const basis = 'Podstawa: ' + [A.n.x01 ? A.n.x01 + ' legów X01' + (X && X.key ? ' (' + esc(X.key) + ')' : '') : null, A.bobs ? A.bobs.n + " Bob's 27" : null, A.rc ? A.rc.n + ' Random Checkout' : null, A.aim ? A.aim.n + ' lotek z pozycją' : null].filter(Boolean).join(', ') +
    '. Normy orientacyjne. Nowa analiza codziennie.';
  if (wide) {
    return html.replace('<!--ads-hello-side-->', '<div class="ads-hello-side"><button class="ads-btn" data-ads-action="report" title="Zwięzły raport do wklejenia w rozmowę z AI (dodatek niczego nie wysyła)">' + icon('down', 15) + 'Kopiuj raport dla AI</button>' +
      '<small>' + basis + '</small></div>');
  }
  html += box('<div style="display:flex;gap:10px;align-items:center"><div style="flex:1;font-size:12px;color:#9ca3af">Chcesz pogadać o treningu? Skopiuj zwięzły raport i wklej go do rozmowy z AI (dodatek niczego nie wysyła).</div>' +
    '<button class="ads-btn" data-ads-action="report">Kopiuj raport</button></div>' +
    '<div style="margin-top:8px;font-size:11px;color:#9ca3af">' + basis + '</div>');
  return html;
}

/**
 * Obrazek przy powitaniu, dobrany do sytuacji: rekord → puchar, seria dni → płomień,
 * powrót po przerwie → wschód słońca, cel dnia na double → tarcza z lotką w doublu, inaczej lotka w T20.
 * Klasa ads-i: uiPolish nie rozciąga go na szerokość panelu.
 */
function coachArt(A, V) {
  const has = (id) => V.F.some((f) => f.id === id);
  const svg = (inner, label) => '<svg class="ads-i ads-art" width="64" height="64" viewBox="0 0 64 64" fill="none" role="img" aria-label="' + label + '">' + inner + '</svg>';
  const board = artBoard, dart = artDart;
  if (has('f-rec-session') || has('f-bobs-rec')) {
    return svg('<path d="M22 12h20v10a10 10 0 0 1-20 0Z" fill="#facc15"/><path d="M22 15h-6a6 6 0 0 0 7 9M42 15h6a6 6 0 0 1-7 9" stroke="#facc15" stroke-width="2.5"/>' +
      '<path d="M29 32h6v8h-6Z" fill="#eab308"/><rect x="23" y="40" width="18" height="5" rx="1.5" fill="#ca8a04"/><path d="M32 16l1.8 3.6 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4-2.9-2.8 4-.6Z" fill="#fef9c3"/>' +
      '<path d="M10 10l2 2M54 10l-2 2M8 30h3M53 30h3" stroke="#fde68a" stroke-width="2" stroke-linecap="round"/>', 'puchar');
  }
  if (has('f-comeback')) {
    return svg('<path d="M8 44h48" stroke="#475569" stroke-width="2" stroke-linecap="round"/><path d="M16 44a16 16 0 0 1 32 0Z" fill="#f59e0b"/>' +
      '<path d="M32 18v-6M16 26l-4-4M48 26l4-4M10 38H5M54 38h5" stroke="#fbbf24" stroke-width="2.5" stroke-linecap="round"/>', 'powrót');
  }
  if (A.act.streak >= 3) {
    return svg('<g transform="translate(32 34) scale(1.75) translate(-20.5 -23)"><path d="M16 30c-6-6-2-14 4-18-1 5 3 7 5 9 2-4 1-8 0-10 7 3 10 12 6 19-2 3-6 4-9 4-3 0-5-1-6-4Z" fill="#f97316"/>' +
      '<path d="M19 30c-2-3 0-6 2-8 0 3 2 4 3 5 1-2 1-3 1-5 3 2 4 6 2 9-2 2-6 2-8-1Z" fill="#fde047"/></g>' +
      '<text x="32" y="61" text-anchor="middle" fill="#fdba74" font-size="10" font-weight="700" font-family="system-ui">' + A.act.streak + ' dni</text>', 'seria');
  }
  if (V.focus && (V.focus.area === 'doubles' || V.focus.area === 'checkout')) {
    return svg(board(27, 37, 23) + dart(27, 16.5, -25), 'double');
  }
  return svg(board(27, 37, 23) + dart(27, 23.5, -32), 'tarcza');
}

// ---------- raport dla AI ----------

function coachReport(A, V) {
  const X = A.x01, L = [];
  L.push('Jesteś moim trenerem darta. Poniżej moje statystyki z Autodarts (liczone lokalnie). Oceń mocne i słabe strony i zaproponuj plan treningu na 2 tygodnie (sesje po ok. ' + V.total + ' min). Pytaj, jeśli czegoś brakuje.');
  L.push('');
  L.push('AKTYWNOŚĆ: dni z grą w 28 dni: ' + A.act.days28 + '; w tym tygodniu: ' + A.act.days7 + '; ostatnia gra: ' + (A.act.idle == null ? '–' : A.act.idle + ' dni temu') + '; typowa sesja: ' + (A.act.sessMin ? Math.round(A.act.sessMin) + ' min' : '–') + '.');
  if (A.act.mixTot) L.push('FORMATY (lotki, 28 dni): ' + Object.keys(A.act.mix).sort((a, b) => A.act.mix[b] - A.act.mix[a]).map((k) => k + ' ' + coachPct((A.act.mix[k] / A.act.mixTot) * 100)).join(', ') + '.');
  if (X) {
    L.push('X01 (' + X.key + ', ' + A.n.x01 + ' legów ogółem, ostatnie ' + X.recent.length + ' legów): średnia ' + coachF(X.avg) + (X.avgBase != null ? ' (wcześniej ' + coachF(X.avgBase) + ')' : '') +
      '; first 9 ' + coachF(X.f9) + '; po 9 lotkach ' + coachF(X.rest) + '; checkout ' + coachPct(X.co) + ' (' + X.coAtt + ' lotek w double)' + '; wygrane legi ' + coachPct(X.win * 100) +
      (X.t100 != null ? '; 100+ na leg ' + coachF(X.t100, 2) : '') + (X.wonDarts ? '; lotki na wygrany leg ' + coachF(X.wonDarts) : '') + '.');
    if (X.fatigue) L.push('Sesje X01: druga połowa sesji średnio ' + coachF(X.fatigue.d) + ' pkt słabsza (typowo ' + X.fatigue.med + ' legów na sesję).');
    if (X.warm) L.push('Pierwsze 2 legi sesji średnio ' + coachF(X.warm.d) + ' pkt słabsze niż reszta.');
    if (A.dbl.finTot) L.push('Najczęstsze double kończące: ' + Object.keys(X.fin).sort((a, b) => X.fin[b] - X.fin[a]).slice(0, 5).map((k) => k + '×' + X.fin[k]).join(', ') + '.');
  }
  if (A.dbl.rank.length) L.push('DOUBLE (X01 + Bob\'s 27): średnio ' + coachPct(A.dbl.rate * 100) + '; najsłabsze: ' + A.dbl.rank.slice(0, 4).map((k) => coachDartName(k) + ' ' + A.dbl.all[k].h + '/' + A.dbl.all[k].a).join(', ') + '; najlepsze: ' + A.dbl.rank.slice(-3).reverse().map((k) => coachDartName(k) + ' ' + A.dbl.all[k].h + '/' + A.dbl.all[k].a).join(', ') + '.');
  if (A.bobs) L.push('BOB\'S 27: ' + A.bobs.n + ' legów; średnia z ostatnich 10: ' + Math.round(A.bobs.last10) + (A.bobs.prev10 != null ? ' (poprzednie 10: ' + Math.round(A.bobs.prev10) + ')' : '') + '; rekord ' + A.bobs.best + '.');
  if (A.rc) L.push('RANDOM CHECKOUT: ' + coachPct(A.rc.rate * 100) + ' udanych; wg przedziałów: ' + Object.keys(A.rc.by).sort((a, b) => parseInt(a, 10) - parseInt(b, 10)).map((k) => k + ' ' + A.rc.by[k].ok + '/' + A.rc.by[k].n).join(', ') + '.');
  if (A.aim) L.push('CELNOŚĆ T20 (' + A.aim.n + ' lotek przy >170): T20 ' + coachPct(A.aim.t20 * 100) + ', 1 ' + coachPct(A.aim.s1 * 100) + ', 5 ' + coachPct(A.aim.s5 * 100) + '; średnie przesunięcie ' + coachF(A.aim.dx, 0) + ' mm poziomo, ' + coachF(A.aim.dy, 0) + ' mm pionowo.');
  const probs = V.F.filter((f) => f.kind === 'problem');
  if (probs.length) L.push('WNIOSKI AUTOMATYCZNE: ' + probs.map((f) => f.title).join('; ') + '.');
  return L.join('\n');
}

// ===== src/core/settingstab.js =====
// ---------------------------------------------------------------------------
// core/settingstab.js – Ustawienia: ustawienia, stan danych, kopia zapasowa, przeliczenie
// (rejestrowana jako ostatni moduł; nie ma danych i nie wysyła zapytań)
// ---------------------------------------------------------------------------

let settingsAskDelete = false; // pokazane pytanie o potwierdzenie usunięcia

registerModule({
  id: 'settings',
  name: 'Ustawienia',
  variants: [],
  onShow() { settingsAskDelete = false; },

  async render(_, ctx) {
    const acct = await currentAccount();
    const sum = await rawSummary(acct);
    const list = await rawGetMeta(acct, 'list');
    const size = (b) => (b < 1048576 ? Math.round(b / 1024) + ' KB' : (b / 1048576).toFixed(1).replace('.', ',') + ' MB');
    const card = (ic, title, inner) => '<section class="ads-card"><div class="ads-cardt">' + icon(ic) + title + '</div>' + inner + '</section>';
    const tile = (l, v, e) => '<div class="ads-tile"><div class="l">' + l + '</div><div class="v">' + v + '</div>' + (e ? '<div class="e">' + e + '</div>' : '') + '</div>';
    const row = (title, desc, ctl) => '<div class="ads-row"><div>' + title + '<small>' + desc + '</small></div>' + ctl + '</div>';
    const full = (await rawIndex(acct)).filter((m) => m.full);
    return card('gear', 'Ustawienia',
      row('<label for="ads-gap">Nowa sesja po przerwie (minuty)</label>', 'Od 15 do 1440. Dłuższa przerwa między legami zaczyna nową sesję X01.', '<input id="ads-gap" type="number" min="15" max="1440" step="15" value="' + getSetting('sessionGapMin') + '" data-ads-change="gap">') +
      row('<label for="ads-auto">Podsumowanie po meczu</label>', 'Po wyjściu z meczu jedna mała synchronizacja, najwyżej co 2 minuty.', '<input id="ads-auto" type="checkbox" ' + (getSetting('autoSync') ? 'checked' : '') + ' data-ads-change="autosync">')) +
    card('eye', 'Widoczne zakładki',
      '<div class="ads-note" style="margin-bottom:6px">Odznacz, czego nie chcesz widzieć w menu. Dane nadal się pobierają, więc po ponownym włączeniu wszystko od razu jest.</div>' +
      UI_GROUPS.filter((g) => groupModules(g.id).length).map((g) => '<label class="ads-row" style="cursor:pointer"><span style="display:flex;align-items:center;gap:8px;flex:1">' + icon(g.id, 18) + esc(g.name) +
        (groupModules(g.id).length > 1 ? '<small style="display:inline;margin-left:4px">' + esc(groupModules(g.id).map((m) => m.tab || m.name).join(', ')) + '</small>' : '') + '</span>' +
        '<input type="checkbox" ' + (uiGroupHidden(g.id) ? '' : 'checked') + ' data-ads-change="group" data-group="' + esc(g.id) + '"></label>').join('')) +
    card('data', 'Twoje dane',
      '<div class="ads-tiles" style="margin:0 0 10px">' + tile('Mecze ze szczegółami', full.length, 'z ' + sum.count + ' na liście') + tile('Miejsce na dysku', size(sum.bytes)) + tile('Lista meczów', list && list.complete ? 'pełna' : 'do sprawdzenia', list && list.complete ? '' : 'przy Odśwież') + '</div>' +
      '<table><tr><th>Wariant</th><th>Mecze</th></tr>' + Object.keys(sum.byVariant).sort().map((k) => '<tr><td>' + esc(k) + '</td><td>' + sum.byVariant[k] + '</td></tr>').join('') + '</table>' +
      '<div class="ads-note" style="margin-top:8px">Zapytania API od otwarcia strony: ' + apiStats.count + (apiStats.last429 ? ' · ostatnie 429: ' + fmtDateTime(apiStats.last429) : '') +
      (lastSync ? ' · ostatnia synchronizacja: ' + fmtDateTime(lastSync.at) + ' (nowe: ' + lastSync.newMatches + (lastSync.pending ? ', zostało: ' + lastSync.pending : '') + ')' : '') + '</div>') +
    card('calc', 'Narzędzia',
      row('Kopia zapasowa', 'Zapisuje mecze i statystyki do pliku JSON w Pobranych.', '<button class="ads-btn" data-ads-action="export">' + icon('down', 15) + 'Eksportuj</button>') +
      row('Przywróć z kopii', 'Dopisuje mecze z pliku tego konta i przywraca zapisane w nim ustawienia.', '<label class="ads-btn">' + icon('up', 15) + 'Importuj<input type="file" class="ads-file" accept=".json,application/json" data-ads-change="import"></label>') +
      row('Zresetuj trenera', 'Wyłącza trenera (wraca jego ekran powitalny) i czyści historię porad i ćwiczeń – rotacja zacznie się od nowa.', '<button class="ads-btn" data-ads-action="coach-reset">' + icon('coach', 15) + 'Resetuj</button>') +
      row('Przelicz statystyki', 'Liczy wszystko od nowa z zapisanych meczów. Bez zapytań do API.', '<button class="ads-btn" data-ads-action="rederive">' + icon('refresh', 15) + 'Przelicz</button>')) +
    card('info', 'O dodatku', '<details><summary>Wersja ' + ADS_VERSION + ' · co robi i co z Twoimi danymi</summary><div style="margin-top:10px;font-size:12px">' + welcomeText() + '</div></details>') +
    card('trash', 'Usuń moje dane', '<div class="ads-note" style="margin-bottom:10px">Usuwa z tej przeglądarki mecze i statystyki tego konta, także kopie ze starszych wersji należące do tego konta, oraz Twoją zgodę. Nic nie zmienia na koncie Autodarts.</div>' +
      (settingsAskDelete
        ? '<div style="color:#fca5a5;margin-bottom:10px">Na pewno? Usunie to ' + sum.count + ' meczów i nie da się tego cofnąć. Ponowne pobranie to zapytania do Autodarts od nowa. Najpierw możesz zrobić eksport.</div><div class="ads-acts"><button class="ads-btn danger" data-ads-action="delete-yes">Tak, usuń</button><button class="ads-btn" data-ads-action="delete-no">Anuluj</button></div>'
        : '<button class="ads-btn danger" data-ads-action="delete">Usuń moje dane…</button>'));
  },

  async onAction(name, el, ctx) {
    if (name === 'gap') {
      const v = Math.max(15, Math.min(1440, parseInt(el.value, 10) || 90));
      setSetting('sessionGapMin', v);
      el.value = v;
      ctx.setStatus('Zapisano: sesja = przerwa ≤ ' + v + ' min.', COLORS.good);
    } else if (name === 'autosync') {
      setSetting('autoSync', !!el.checked);
      ctx.setStatus('Podsumowanie po meczu: ' + (el.checked ? 'włączone.' : 'wyłączone.'), COLORS.good);
    } else if (name === 'group') {
      const gid = el.dataset.group;
      const hidden = new Set(getSetting('hiddenGroups') || []);
      if (el.checked) hidden.delete(gid); else hidden.add(gid);
      if (!UI_GROUPS.some((g) => groupModules(g.id).length && !hidden.has(g.id))) { el.checked = true; ctx.setStatus('Zostaw widoczną co najmniej jedną zakładkę.'); return; }
      setSetting('hiddenGroups', [...hidden]);
      drawTabs(modules.find((m) => m.id === 'settings'));
      const name = (UI_GROUPS.find((g) => g.id === gid) || {}).name || gid;
      ctx.setStatus((el.checked ? 'Pokazano: ' : 'Ukryto: ') + name + '.', COLORS.good);
    } else if (name === 'coach-reset') {
      await coachReset(await currentAccount());
      ctx.setStatus('Trener zresetowany – w zakładce Trener znów jest ekran powitalny.', COLORS.good);
    } else if (name === 'rederive') {
      ctx.setStatus('Przeliczam z danych lokalnych…');
      const ok = await rederiveModules();
      if (ok === null) { ctx.setStatus('Trwa synchronizacja – spróbuj za chwilę.'); return; }
      ctx.setStatus(ok ? 'Przeliczono.' : 'Przeliczono, ale brak miejsca na dysku.', ok ? COLORS.good : COLORS.bad);
      ctx.rerender();
    } else if (name === 'delete' || name === 'delete-no') {
      settingsAskDelete = name === 'delete';
      ctx.rerender();
    } else if (name === 'delete-yes') {
      settingsAskDelete = false;
      let ok;
      try { ok = await deleteMyData(); } catch (e) { ctx.rerender(); ctx.setStatus('Nie udało się usunąć wszystkiego: ' + e.message, COLORS.bad); return; }
      if (!ok) { ctx.setStatus('Trwa synchronizacja – spróbuj za chwilę.'); ctx.rerender(); return; }
      uiLastSyncAt = 0;
      showWelcome();
      ctx.setStatus('Dane usunięte z tej przeglądarki.', COLORS.good);
    } else if (name === 'export') {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(await exportBackup(), { type: 'application/json' }));
      a.download = 'autodarts-stats-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      ctx.setStatus('Zapisano kopię: ' + a.download + ' (folder Pobrane).', COLORS.good);
    } else if (name === 'import') {
      const f = el.files && el.files[0];
      if (!f) return;
      try {
        const acct = await currentAccount();
        const count = async () => (await rawIndex(acct)).filter((m) => m.full).length;
        const before = await count();
        const n = await importBackup(await f.text());
        if (n === null) { ctx.setStatus('Trwa synchronizacja – spróbuj za chwilę.'); return; }
        ctx.setStatus('Wczytano z kopii: ' + n + ' meczów (nowych: ' + ((await count()) - before) + ').', COLORS.good);
        ctx.rerender();
      } catch (e) {
        ctx.setStatus('Import nieudany: ' + (e instanceof SyntaxError ? 'plik nie jest poprawnym plikiem JSON' : e.message), COLORS.bad);
      } finally {
        el.value = ''; // ten sam plik można wybrać ponownie
      }
    }
  },
});

/** Kopia zapasowa jako kawałki tekstu JSON (duża historia w jednym stringu byłaby ciężka). */
async function exportBackup() {
  const acct = await currentAccount();
  const c = await loadCache(acct);
  const head = JSON.stringify({ app: 'autodarts-stats', version: ADS_VERSION, account: acct, exportedAt: new Date().toISOString(), cache: { modules: c.modules }, settings: localStorage.getItem(SETTINGS_KEY) });
  const parts = [head.slice(0, -1), ',"raw":['];
  let n = 0;
  await rawEach(acct, (await rawIndex(acct)).filter((m) => m.full).map((m) => m.id), (s) => parts.push((n++ ? ',' : '') + JSON.stringify(s)));
  parts.push(']}');
  return parts;
}

/** Wczytuje kopię zapasową bieżącego konta. Zwraca liczbę meczów albo null (zajęte). */
async function importBackup(text) {
  const data = JSON.parse(text);
  if (data.app !== 'autodarts-stats' || !Array.isArray(data.raw)) throw new Error('to nie jest plik eksportu Autodarts Stats');
  const acct = await currentAccount();
  const full = data.raw.filter((m) => m && !m.stub);
  const foreign = full.some((m) => rawOwner(m) !== acct);
  if ((data.account && data.account !== acct) || (full.length && !full.some((m) => rawOwner(m) === acct))) throw new Error('kopia należy do innego konta');
  if (syncing) return null;
  return withLock(acct, async () => {
    const n = await rawImport(acct, data.raw);
    // cache z pliku tylko tam, gdzie lokalnie nic nie ma (np. stare dane Bob's 27 spoza magazynu)
    const c = await loadCache(acct, true);
    if (!foreign) for (const [id, st] of Object.entries((data.cache && data.cache.modules) || {})) {
      if (!st || !st.matches) continue;
      if (!c.modules[id]) c.modules[id] = st;
      else if (c.modules[id].v === st.v) for (const [mid, m] of Object.entries(st.matches)) if (!c.modules[id].matches[mid]) c.modules[id].matches[mid] = m;
    }
    if (!(await saveCache(c, Object.keys(c.modules))) || !(await deriveModules(acct))) throw new Error('brak miejsca na dysku');
    importSettings(data.settings);
    return n;
  });
}

/** Ustawienia z kopii: tylko znane pola z poprawnymi wartościami (plik mógł zostać zmieniony ręcznie). */
function importSettings(json) {
  let s = null;
  try { s = JSON.parse(json); } catch (e) { /* ignore */ }
  if (!s || typeof s !== 'object') return;
  if (Number.isFinite(s.sessionGapMin)) setSetting('sessionGapMin', Math.max(15, Math.min(1440, Math.round(s.sessionGapMin))));
  if (typeof s.autoSync === 'boolean') setSetting('autoSync', s.autoSync);
  if (Array.isArray(s.hiddenGroups)) {
    const h = s.hiddenGroups.filter((g) => UI_GROUPS.some((x) => x.id === g));
    if (UI_GROUPS.some((g) => groupModules(g.id).length && h.indexOf(g.id) < 0)) setSetting('hiddenGroups', h);
  }
}

// ===== src/main.js =====
// ---------------------------------------------------------------------------
// main.js – start (dołączany przez build.js NA KOŃCU, po wszystkich modułach)
// ADS_TARGET jest wstawiane przez build.js: 'userscript' | 'bookmarklet'
// ---------------------------------------------------------------------------

// Uchwyt do debugowania w konsoli (np. __adstats.cache()) i do ponownego kliknięcia bookmarkletu
window.__adstats = {
  version: ADS_VERSION,
  open: openPanel,
  modules,
  cache: async () => loadCache(await currentAccount()),
  sync: () => syncAll(console.log),
  rederive: rederiveModules,
  raw: async (variant) => rawAll(await currentAccount(), variant ? [variant] : null),
  index: async () => rawIndex(await currentAccount()),
  rawSummary: async () => rawSummary(await currentAccount()),
  apiStats,
  hasToken: () => !!auth,
  // podgląd odpowiedzi API przy pisaniu modułów (tylko GET, przez kolejkę z limitem):
  // await __adstats.get('/as/v0/matches/filter?size=5&page=0&sort=-finished_at&variant=X01')
  get: async (path) => { await consentGate(); return apiGet(path); },
  selfCheck,
  // dla testów (tests/run.js)
  _t: { coach: { analyze: coachAnalyze, plan: coachPlanDay, findings: coachFindings, report: coachReport, bench: coachBench, reset: coachReset }, boardTargetXY, boardPolarOffset, boardAngle, x01MyLegs, x01Darts, bobsRounds, slimStats, getSetting, setSetting, syncAll, syncChainOk, syncEtaMs, syncEtaText, importBackup, exportBackup, hasConsent, setConsent, acceptWelcome, deleteMyData, welcomeText, autoSyncNow, UI_GROUPS, ART, groupModules, showToast, uiLastTab, uiVisibleGroups, uiGroupHidden },
};

/**
 * Sprawdza spójność obliczeń na WSZYSTKICH lokalnie zapisanych meczach (bez API):
 *  X01: wygrany leg ⇔ moja tura kończy na 0; Bob's 27: wynik z rund = wynik końcowy z API;
 *  Random Checkout: udany leg ⇔ checkoutsHit > 0. Zwraca liczniki i przykłady niezgodności.
 */
async function selfCheck() {
  const out = { x01Legs: 0, x01Bad: [], bobsLegs: 0, bobsBad: [], rcLegs: 0, rcBad: [] };
  for (const s of await rawAll(await currentAccount(), null)) {
    const idx = myPlayerIndex(s), me = (s.players || [])[idx];
    if (!me) continue;
    if (s.variant === 'X01') {
      for (const l of x01MyLegs(s, idx)) { out.x01Legs++; if (l.won !== !!l.fin) out.x01Bad.push(s.id + ' @ ' + l.at); }
    } else if (s.variant === "Bob's 27") {
      for (const g of s.games || []) {
        if (!g.finishedAt) continue;
        out.bobsLegs++;
        const calc = bobsRounds(g, me.id).reduce((a, r) => a + (r.hits ? 2 * r.target * r.hits : -2 * r.target), 27);
        if (calc !== g.scores[idx]) out.bobsBad.push(s.id + ': ' + calc + ' ≠ ' + g.scores[idx]);
      }
    } else if (s.variant === 'Random Checkout') {
      const mod = modules.find((m) => m.id === 'randomcheckout');
      const d = mod && mod.extract(s, idx);
      for (const l of (d && d.legs) || []) { out.rcLegs++; if (l.ok !== (l.coHit > 0)) out.rcBad.push(s.id + ' @ ' + l.at); }
    }
  }
  out.ok = !out.x01Bad.length && !out.bobsBad.length && !out.rcBad.length;
  return out;
}

if (ADS_TARGET === 'bookmarklet') {
  // bookmarklet startuje późno – token złapiemy dopiero z kolejnego zapytania aplikacji,
  // więc od razu otwieramy panel (ensureToken w razie potrzeby wymusi zapytanie)
  openPanel();
} else {
  const start = () => { ensureUI(); startAutoSync(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}

})();

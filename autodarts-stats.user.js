// ==UserScript==
// @name         Autodarts Stats
// @namespace    https://barthicus.github.io/autodarts-stats-install/
// @version      3.2.0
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
  const ADS_VERSION = "3.2.0";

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
  return Object.assign(p, { newIds: run.newIds, saveOk, listComplete: !!(meta && meta.complete) });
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
  const { have, total } = syncProgress(known);
  let row = 0;
  for (const e of batch) {
    st('Pobieram mecze… mam ' + (have + run.newIds.length) + ' z ' + total + (gap ? ' · tryb oszczędny' : ''));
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

/** Rysunek całej tarczy z kropkami: dots = [{ x, y, color }]. */
function boardSvg(dots, size) {
  const S = size || 300, c = S / 2, k = S / 2 / 1.13;
  const P = (x, y) => (c + x * k).toFixed(1) + ',' + (c - y * k).toFixed(1);
  let s = '<svg width="' + S + '" height="' + S + '" style="display:block;margin:8px auto;font:10px system-ui">';
  s += '<circle cx="' + c + '" cy="' + c + '" r="' + (k * 1.0) + '" fill="#0f172a" stroke="#475569"/>';
  for (const r of [BOARD_R.dIn, BOARD_R.tOut, BOARD_R.tIn, BOARD_R.bullOut, BOARD_R.bullIn]) s += '<circle cx="' + c + '" cy="' + c + '" r="' + (k * r).toFixed(1) + '" fill="none" stroke="#475569" stroke-width=".8"/>';
  for (let i = 0; i < 20; i++) {
    const a = ((90 - 9 - i * 18) * Math.PI) / 180;
    s += '<line x1="' + (c + Math.cos(a) * k * BOARD_R.bullOut).toFixed(1) + '" y1="' + (c - Math.sin(a) * k * BOARD_R.bullOut).toFixed(1) + '" x2="' + (c + Math.cos(a) * k).toFixed(1) + '" y2="' + (c - Math.sin(a) * k).toFixed(1) + '" stroke="#334155" stroke-width=".8"/>';
    const am = ((90 - i * 18) * Math.PI) / 180;
    s += '<text x="' + (c + Math.cos(am) * k * 1.07).toFixed(1) + '" y="' + (c - Math.sin(am) * k * 1.07 + 3.5).toFixed(1) + '" text-anchor="middle" fill="#9ca3af">' + BOARD_ORDER[i] + '</text>';
  }
  for (const d of dots) {
    const [x, y] = P(d.x, d.y).split(',');
    s += '<circle cx="' + x + '" cy="' + y + '" r="2.2" fill="' + d.color + '" fill-opacity=".75"/>';
  }
  return s + '</svg>';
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
  other: '<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2 6.3M20 5v6h-6"/>',
  gear: '<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h7M15 17h5"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="13" cy="17" r="2"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  data: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  calc: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8.5 7h7M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16h.01M12 16h.01M15.5 16h.01"/>',
  down: '<path d="M12 4v11M7 11l5 5 5-5M4 20h16"/>',
  up: '<path d="M12 16V5M7 9l5-5 5 5M4 20h16"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.5h.01"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
};

/** Ikona SVG (kolor = kolor tekstu). */
const icon = (k, size) => '<svg class="ads-i" width="' + (size || 18) + '" height="' + (size || 18) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[k] || ICONS.other) + '</svg>';

/** Grupy głównej nawigacji; moduł wskazuje swoją przez `group` (brak = „Inne”). */
const UI_GROUPS = [
  { id: 'x01', name: 'X01' },
  { id: 'bobs', name: "Bob's 27" },
  { id: 'rc', name: 'Checkout' },
  { id: 'map', name: 'Mapa' },
  { id: 'act', name: 'Aktywność' },
  { id: 'other', name: 'Inne' },
];

const UI_CSS = `
#adstats-btn{position:fixed;right:16px;bottom:16px;z-index:99999;display:flex;align-items:center;gap:8px;padding:9px 14px;border-radius:999px;border:1px solid #3b82f6;background:#0b1530;color:#fff;font:600 13px system-ui;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.4)}
#adstats-btn:hover{background:#13224a}
#adstats-btn .ads-i{color:#60a5fa}
#adstats-panel{position:fixed;right:16px;bottom:64px;z-index:99999;box-sizing:border-box;width:min(440px,calc(100vw - 24px));max-height:calc(100vh - 88px);flex-direction:column;overflow:hidden;border-radius:16px;border:1px solid #273449;background:#0f1626;color:#e5e7eb;font:13px/1.5 system-ui;box-shadow:0 12px 40px rgba(0,0,0,.6);text-align:left}
#adstats-panel *{box-sizing:border-box}
#adstats-panel button{font-family:inherit;line-height:1.3;cursor:pointer}
#adstats-panel :focus-visible,#adstats-btn:focus-visible{outline:2px solid #60a5fa;outline-offset:1px}
#adstats-panel .ads-i{flex:none;display:block}
.ads-head{display:flex;align-items:center;gap:6px;padding:12px 12px 10px 16px;background:#131d33}
.ads-title{display:flex;align-items:center;gap:8px;flex:1;font-size:15px;font-weight:700;white-space:nowrap}
.ads-title .ads-i{color:#60a5fa}
.ads-hb{display:flex;align-items:center;gap:6px;padding:6px 9px;border-radius:8px;border:1px solid transparent;background:none;color:#cbd5e1;font-size:12px}
.ads-hb:hover{background:#1e2b47;color:#fff}
.ads-hb.on{background:#1d3a6e;color:#fff}
.ads-hb:disabled{opacity:.6;cursor:default}
.ads-hb.spin .ads-i{animation:ads-spin 1s linear infinite}
@keyframes ads-spin{to{transform:rotate(360deg)}}
#adstats-tabs{background:#131d33;border-bottom:1px solid #273449;padding:0 10px 10px}
.ads-groups{display:flex;gap:4px}
.ads-group{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;gap:4px;padding:8px 2px;border:1px solid transparent;border-radius:10px;background:none;color:#94a3b8;font-size:11px;font-weight:600;white-space:nowrap}
.ads-group:hover{background:#1e2b47;color:#fff}
.ads-group.on{background:#1d3a6e;border-color:#3b82f6;color:#fff}
.ads-group.on .ads-i{color:#93c5fd}
.ads-subs{display:flex;gap:2px;margin-top:8px;padding:3px;border-radius:9px;background:#0b1220}
.ads-sub{flex:1;padding:6px 4px;border:0;border-radius:7px;background:none;color:#94a3b8;font-size:12px;white-space:nowrap}
.ads-sub:hover{color:#fff}
.ads-sub.on{background:#273449;color:#fff;font-weight:600}
#adstats-status{padding:9px 16px;font-size:12px;background:#1a2338;border-bottom:1px solid #273449}
.ads-strow{display:flex;align-items:center;gap:10px}
.ads-strow span{flex:1}
.ads-bar{height:4px;margin-top:7px;border-radius:2px;background:#0b1220;overflow:hidden}
.ads-bar i{display:block;height:100%;background:#3b82f6}
#adstats-body{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;color-scheme:dark;scrollbar-width:thin;scrollbar-color:#334766 transparent;padding:12px 14px 16px}
#adstats-body.busy{opacity:.5}
#adstats-panel .ads-card{margin:0 0 10px;padding:13px 14px;border:1px solid #222e45;border-radius:12px;background:#141d30}
#adstats-panel .ads-card:last-child{margin-bottom:0}
.ads-cardh{margin-bottom:6px;color:#94a3b8;font-size:12px;font-weight:600}
.ads-cardt{display:flex;align-items:center;gap:8px;margin-bottom:8px;font-size:14px;font-weight:600}
.ads-cardt .ads-i{color:#60a5fa}
.ads-tiles{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}
.ads-tile{flex:1 1 112px;padding:8px 10px;border-radius:9px;background:#0b1220}
.ads-tile .l{color:#94a3b8;font-size:11px;line-height:1.3}
.ads-tile .v{font-size:17px;font-weight:700}
.ads-tile .e{color:#94a3b8;font-size:11px;line-height:1.35}
.ads-empty{padding:36px 20px;text-align:center;color:#94a3b8}
.ads-empty .ads-i{margin:0 auto 10px;color:#475569}
#adstats-body svg.ads-fit{display:block;width:100%;height:auto;max-width:400px;margin:10px auto 6px!important}
#adstats-panel .ads-opts{display:flex!important;flex-wrap:wrap;gap:2px!important;width:fit-content;max-width:100%;margin:0 0 8px!important;padding:3px;border-radius:9px;background:#0b1220;border:1px solid #222e45}
#adstats-panel .ads-tab{padding:5px 10px;border:0;border-radius:7px;background:none;color:#94a3b8;font-size:12px}
#adstats-panel .ads-tab:hover{color:#fff}
#adstats-panel .ads-tab.on{background:#1d3a6e;color:#fff;font-weight:600}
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
#adstats-panel tr:nth-child(odd) td{background:#182339}
#adstats-panel td:first-child,#adstats-panel th:first-child{text-align:left}
#adstats-panel summary{cursor:pointer;list-style-position:inside}
.ads-toast{position:fixed;right:16px;bottom:64px;z-index:100000;box-sizing:border-box;width:min(340px,calc(100vw - 24px));padding:14px 16px;border-radius:14px;background:#131d33;border:1px solid #3b82f6;color:#e5e7eb;font:13px/1.5 system-ui;box-shadow:0 12px 40px rgba(0,0,0,.6)}
.ads-toast button{border:0;background:none;color:#cbd5e1;font:600 12px system-ui;cursor:pointer;padding:4px}
.ads-toast .ads-i{display:block}
@media (max-width:430px){.ads-hb .t{display:none}.ads-group{font-size:10px}}
@media (prefers-reduced-motion:reduce){.ads-hb.spin .ads-i{animation:none}}
`;

/** Układa HTML modułu: sekcje → karty, linie „Etykieta: wartość” → kafelki, wykresy → na szerokość panelu. */
function uiPolish(root) {
  const isSection = (n) => n.nodeType === 1 && /border-top:\s*1px solid/.test(n.getAttribute('style') || '');
  const isBar = (n) => n.nodeType === 1 && n.classList.contains('ads-opts');
  const strip = (n) => { n.style.border = n.style.borderTop = ''; n.style.margin = n.style.marginTop = ''; n.style.padding = n.style.paddingTop = ''; };
  const card = () => { const c = document.createElement('section'); c.className = 'ads-card'; return c; };

  let open = null; // karta nagłówka, do której trafia wszystko aż do następnej sekcji
  for (const n of Array.from(root.childNodes)) {
    if (n.nodeType === 3 && !n.textContent.trim()) { n.remove(); continue; }
    if (isSection(n)) {
      const header = /margin-top/.test(n.getAttribute('style')); // nagłówek listy; sama treść jest dalej
      strip(n);
      const c = card();
      root.insertBefore(c, n);
      if (header) { n.className = 'ads-cardh'; c.appendChild(n); open = c; } else { while (n.firstChild) c.appendChild(n.firstChild); n.remove(); open = null; }
    } else if (n.nodeType === 1 && n.classList.contains('ads-card')) open = null;
    else if (isBar(n) || (n.nodeType === 1 && (n.id || n.classList.contains('ads-empty')))) open = null;
    else {
      if (!open) { open = card(); root.insertBefore(open, n); } // luźny tekst też dostaje kartę
      open.appendChild(n);
    }
  }
  for (const c of root.querySelectorAll('.ads-card')) uiTiles(c);
  for (const s of root.querySelectorAll('svg:not(.ads-i)')) {
    const w = parseFloat(s.getAttribute('width')), h = parseFloat(s.getAttribute('height'));
    if (w && h && !s.hasAttribute('viewBox')) s.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    s.classList.add('ads-fit');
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

// ===== src/core/ui.js =====
// ---------------------------------------------------------------------------
// core/ui.js – przycisk „📊 Autodarts Stats”, panel z zakładkami, opcje modułów, komunikat (toast)
//
// Synchronizacja z API: przy otwarciu panelu (najwyżej raz na UI_SYNC_MIN_GAP_MS) i przyciskiem
// „Odśwież”. Przełączanie zakładek NIE wysyła zapytań.
// ---------------------------------------------------------------------------

const UI_KEY = 'adstats-ui-v1'; // { tab, opts: { <moduleId>: {…} } } – tylko wygoda, może zniknąć
const UI_SYNC_MIN_GAP_MS = 60 * 1000;
let uiPanel, uiBody, uiStatus, uiTabs, uiRefresh, uiGear, welcomeOn = false, statusDone = false, activeId = null, uiLastSyncAt = 0;

function uiPrefs() { try { return JSON.parse(localStorage.getItem(UI_KEY)) || {}; } catch (e) { return {}; } }
function uiSavePrefs(p) { try { localStorage.setItem(UI_KEY, JSON.stringify(p)); } catch (e) { /* ignore */ } }

function ensureUI() {
  if (document.getElementById('adstats-btn')) return;
  // inne konto w tej samej karcie: nie pokazuj danych poprzedniego
  onAccountChange = () => {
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
    '<button class="ads-hb" id="adstats-close" title="Zamknij" aria-label="Zamknij">' + icon('close', 16) + '</button></div>' +
    '<div id="adstats-tabs"><div class="ads-groups"></div><div class="ads-subs"></div></div>' +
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

  const groups = uiTabs.querySelector('.ads-groups');
  for (const g of UI_GROUPS) {
    const list = groupModules(g.id);
    if (!list.length) continue;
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
  uiPanel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePanel(); btn.focus(); } });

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
  uiPanel.style.display = 'flex';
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

function closePanel() { uiPanel.style.display = 'none'; }

const groupModules = (gid) => modules.filter((m) => m.id !== 'settings' && (UI_GROUPS.some((g) => g.id === m.group) ? m.group : 'other') === gid);

/** Ostatnio oglądana zakładka statystyk (nie ustawienia). */
function uiLastTab() {
  const saved = uiPrefs().tab;
  return modules.some((m) => m.id === saved && m.id !== 'settings') ? saved : 'x01sessions';
}

function selectTab(id) {
  const mod = modules.find((m) => m.id === id);
  const changed = activeId !== id;
  activeId = id;
  if (id !== 'settings') {
    const p = uiPrefs();
    const gid = UI_GROUPS.some((g) => g.id === mod.group) ? mod.group : 'other';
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
  const gid = isSet ? null : UI_GROUPS.some((g) => g.id === mod.group) ? mod.group : 'other';
  for (const t of uiTabs.querySelectorAll('.ads-group')) { t.classList.toggle('on', t.dataset.group === gid); t.setAttribute('aria-pressed', String(t.dataset.group === gid)); }
  uiGear.classList.toggle('on', isSet);
  uiGear.setAttribute('aria-pressed', String(isSet));
  const subs = uiTabs.querySelector('.ads-subs');
  const list = gid ? groupModules(gid) : [];
  subs.style.display = list.length > 1 ? 'flex' : 'none';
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
 */
function moduleCtx(mod) {
  const opts = moduleOpts(mod.id);
  return {
    opt: (k, d) => (opts[k] != null ? opts[k] : d),
    buttons: (k, cur, list) => '<div class="ads-opts" style="display:flex;flex-wrap:wrap;gap:4px;margin:4px 0">' + list.map((o) =>
      '<button class="ads-tab' + (String(o.v) === String(cur) ? ' on' : '') + '" data-ads-set="' + esc(k) + '" data-ads-val="' + esc(o.v) + '">' + esc(o.label) + '</button>').join('') + '</div>',
    rerender: () => renderModule(mod),
    setStatus,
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
    const html = await mod.render(data, moduleCtx(mod));
    if (accountId !== acct) return;
    if (seq === renderSeq && activeId === mod.id) {
      const top = uiBody.scrollTop;
      uiBody.innerHTML = /</.test(html) ? html : '<div class="ads-empty">' + icon(mod.group || 'other', 36) + html + '</div>';
      uiPolish(uiBody);
      uiBody.classList.remove('busy');
      uiBody.scrollTop = top;
    }
  } catch (e) {
    console.error('[adstats] ' + mod.id + '.render', e);
    if (seq === renderSeq) uiBody.classList.remove('busy');
    if (seq === renderSeq) uiBody.innerHTML = '<div style="color:#f87171">Błąd modułu: ' + esc(e.message) + '</div>';
  }
}

/** Synchronizacja z API i ponowny render. force=false: pomija, jeśli była < 1 min temu. */
async function runSync(force) {
  if (!force && Date.now() - uiLastSyncAt < UI_SYNC_MIN_GAP_MS) return null;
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
    else if (r.pending || r.listComplete === false) setStatus('Masz ' + r.have + ' z ' + r.total + (r.listComplete ? '' : '+') + ' meczów (od najnowszych).', null, { label: 'Pobierz kolejną partię', run: () => runSync(true) });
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

const WELCOME_VERSION = 1;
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
    '<div>Pobiera historię Twoich meczów i liczy z niej statystyki: X01, Bob\'s 27, Random Checkout, mapę rzutów i aktywność.</div>' +
    h('Twoje dane') +
    li('✅', 'Łączy się tylko z Autodarts i tylko odczytuje. Niczego nie zmienia na Twoim koncie.') +
    li('✅', 'Autor nie dostaje Twoich danych. Bez własnego serwera, reklam i śledzenia.') +
    li('✅', 'Mecze i statystyki są zapisane w tej przeglądarce. Wyczyszczenie danych strony usuwa też statystyki.') +
    li('✅', 'Korzysta z Twojego zalogowania. Nie zna hasła, a tokenu nie zapisuje.') +
    h('Zanim zaczniesz') +
    li('⚠️', '<span><b>Używasz na własną odpowiedzialność.</b> Regulamin Autodarts zabrania automatycznego pobierania danych i nieautoryzowanych narzędzi bez pisemnej zgody. Autodarts może ograniczyć lub zablokować konto.</span>') +
    li('⏳', 'Pierwsze pobranie idzie powoli, partiami po ' + SYNC_MAX_PER_RUN + ' meczów (ok. 2,5 min każda), żeby nie obciążać serwera.');
}

/** Pokazuje ekran powitalny w panelu zamiast zakładek. */
function showWelcome() {
  const acct = accountId;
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
    if (!mod.summary || !mod.extract) continue;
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
    html: keys.length > 1 ? ctx.buttons('g', cur, keys.map((k) => ({ v: k, label: k + ' (' + counts[k] + ')' }))) : '<div style="color:#9ca3af;font-size:12px">' + esc(cur || '') + '</div>',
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

  render(matches) {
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
      (weakest.length ? '<div style="margin-top:6px">Najsłabsze: ' + weakest.map((n) => '<b>' + name(n) + '</b> ' + pct(rate(t[n]))).join(' · ') + '</div>' : ''));
    html += '<div style="margin-top:8px;padding-top:8px;border-top:1px solid #333;font-size:12px;color:#9ca3af">% trafień per double' + (range !== 'all' ? ' (▲▼ vs wszystkie legi)' : '') + ':</div>' +
      nums.map((n) => {
        const r = rate(t[n]);
        const d = range !== 'all' && tAll[n] ? r - rate(tAll[n]) : null;
        return '<div style="display:flex;align-items:center;gap:6px;font-size:12px"><span style="width:34px;color:#9ca3af">' + name(n) + '</span>' +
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

// ===== src/modules/x01sessions.js =====
// ---------------------------------------------------------------------------
// modules/x01sessions.js – X01: średnia per sesja (sesja = legi z przerwą ≤ 90 min)
// ---------------------------------------------------------------------------

registerModule({
  id: 'x01sessions',
  name: 'X01 sesje',
  group: 'x01', tab: 'Sesje',
  variant: 'X01',
  dataVersion: 3, // 2: key raz na mecz; 3: won z winnerPlayerId

  extract(s, idx) {
    return x01Extract(s, idx, ['won', 'darts', 'pts', 'f9', 'f9d', 'co', 'coHit']);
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

    let html = g.html;
    html += uiBox(
      uiBig(fx(best.avg), 'najlepsza sesja (' + fmtDate(best.at) + ', ' + best.n + ' legów)') +
      '<div style="margin-top:6px">Średnia ogółem: <b>' + fx(x01Avg(g.legs)) + '</b> · First 9: <b>' + fx(x01F9(g.legs)) + '</b></div>' +
      '<div>Ostatnia sesja: <b>' + fx(last.avg) + '</b>' + (prevAvg != null ? ' vs średnia 5 poprzednich ' + fx(prevAvg) + ' ' + uiDelta(last.avg - prevAvg) : '') + '</div>' +
      '<div style="color:#9ca3af;font-size:12px">' + sessions.length + ' sesji · ' + g.legs.length + ' legów · sesja = przerwa ≤ ' + getSetting('sessionGapMin') + ' min</div>' +
      lineChart(sessions.slice(-60).map((x) => ({ v: Math.round(x.avg * 10) / 10, at: x.at })), {
        roll: 5, best: 'max', labels: { value: 'średnia sesji', roll: 'średnia z 5 sesji', best: 'najlepsza' },
      }) +
      (sessions.length > 60 ? '<div style="color:#9ca3af;font-size:11px">wykres: ostatnie 60 sesji</div>' : ''));
    html += '<div style="margin-top:8px;padding-top:8px;border-top:1px solid #333;font-size:12px;color:#9ca3af">Ostatnie sesje:</div>' +
      '<table><tr><th>Start</th><th>Legi (W)</th><th>Śr.</th><th>F9</th><th>CO%</th></tr>' +
      sessions.slice(-12).reverse().map((x) => '<tr><td>' + fmtDateTime(x.at) + '</td><td>' + x.n + ' (' + x.won + ')</td><td><b>' + fx(x.avg) + '</b></td><td>' + fx(x.f9) + '</td><td>' + pct(x.co) + '</td></tr>').join('') +
      '</table>';
    return html;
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

    html += uiBox(
      uiBig(pct(x01Co(legs)), 'checkout % ogółem (' + legs.reduce((a, l) => a + (l.coHit || 0), 0) + '/' + legs.reduce((a, l) => a + (l.co || 0), 0) + ')') +
      '<div style="margin-top:6px">Ostatnie 50 legów: <b>' + pct(x01Co(last50)) + '</b></div>' +
      (hiCo ? '<div>Najwyższy checkout: <b>' + hiCo.finPts + '</b> (' + esc(hiCo.fin) + ', ' + fmtDate(hiCo.at) + ')</div>' : '') +
      (finished.length ? '<div>Średni checkout: <b>' + fx(mean(finished.map((l) => l.finPts))) + '</b></div>' : '') +
      lineChart(sessions.slice(-60).map((x) => ({ v: Math.round(x.co * 10) / 10, at: x.at })), {
        roll: 5, best: 'max', fmtValue: (v) => v + '%', labels: { value: 'CO% sesji', roll: 'średnia z 5 sesji', best: 'najlepsza' },
      }));

    // doubles: kończące legi + próby/trafienia z rzutów
    const dbl = {};
    for (const l of legs) {
      for (const k of Object.keys(l.att || {})) { const d = dbl[k] || (dbl[k] = { a: 0, h: 0, f: 0 }); d.a += l.att[k][0]; d.h += l.att[k][1]; }
      if (l.fin) (dbl[l.fin] || (dbl[l.fin] = { a: 0, h: 0, f: 0 })).f++;
    }
    const rows = Object.keys(dbl).filter((k) => dbl[k].a || dbl[k].f).sort((a, b) => dbl[b].f - dbl[a].f || dbl[b].a - dbl[a].a);
    html += '<div style="margin-top:8px;padding-top:8px;border-top:1px solid #333;font-size:12px;color:#9ca3af">Doubles, na których kończę (próba = lotka przy pozostałych 2n / 50):</div>' +
      '<table><tr><th>Pole</th><th>Zakończenia</th><th>Próby</th><th>Skuteczność</th></tr>' +
      rows.slice(0, 15).map((k) => { const d = dbl[k]; return '<tr><td>' + esc(k) + '</td><td><b>' + d.f + '</b></td><td>' + d.a + '</td><td>' + (d.a ? pct((d.h / d.a) * 100) : '–') + '</td></tr>'; }).join('') +
      '</table>' + (rows.length > 15 ? '<div style="color:#9ca3af;font-size:11px">pokazano 15 z ' + rows.length + '</div>' : '');
    return html;
  },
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
    html += uiBox(
      (bestLeg ? uiBig(bestLeg.darts + ' lotek', 'najkrótszy wygrany leg (' + fmtDate(bestLeg.at) + ')') : '<div>Brak wygranych legów.</div>') +
      '<div style="margin-top:6px">Wygrane legi: <b>' + won.length + '</b>/' + legs.length + (won.length ? ' · Lotek na wygrany leg: <b>' + fx(mean(won.map((l) => l.darts))) + '</b>' : '') + '</div>' +
      '<div>First 9: <b>' + fx(x01F9(legs)) + '</b> · po 9 lotkach: <b>' + fx(restAvg) + '</b>' + (restAvg != null ? ' (' + uiDelta(restAvg - x01F9(legs)) + ')' : '') + '</div>' +
      (hiTurn ? '<div>Najwyższa tura: <b>' + hiTurn.hi + '</b> (' + fmtDate(hiTurn.at) + ')</div>' : ''));

    // 100+/140+/180 na leg
    html += uiBox(
      '<table><tr><th></th><th>Razem</th><th>Na leg</th><th>Ost. 20 legów</th></tr>' +
      [['100+', 't100'], ['140+', 't140'], ['180', 't180']].map(([lab, k]) => {
        const l20 = legs.slice(-20);
        return '<tr><td>' + lab + '</td><td><b>' + sum(k) + '</b></td><td>' + fx(sum(k) / legs.length, 2) + '</td><td>' + fx(l20.reduce((a, l) => a + (l[k] || 0), 0) / l20.length, 2) + '</td></tr>';
      }).join('') + '</table>');

    // rozkład lotek na wygrany leg + wykres
    if (won.length) {
      const bins = [[0, 15, '≤15'], [16, 18, '16–18'], [19, 21, '19–21'], [22, 24, '22–24'], [25, 30, '25–30'], [31, 39, '31–39'], [40, 1e9, '40+']];
      const maxN = Math.max(...bins.map(([a, b]) => won.filter((l) => l.darts >= a && l.darts <= b).length));
      html += '<div style="margin-top:8px;padding-top:8px;border-top:1px solid #333;font-size:12px;color:#9ca3af">Lotki na wygrany leg:</div>' +
        bins.map(([a, b, lab]) => {
          const n = won.filter((l) => l.darts >= a && l.darts <= b).length;
          return '<div style="display:flex;align-items:center;gap:6px;font-size:12px"><span style="width:44px;color:#9ca3af">' + lab + '</span>' +
            '<span style="flex:1;background:#1f2937;height:10px;border-radius:3px"><span style="display:block;height:10px;border-radius:3px;background:#3b82f6;width:' + (maxN ? (n / maxN) * 100 : 0) + '%"></span></span><b style="width:24px;text-align:right">' + n + '</b></div>';
        }).join('') +
        lineChart(won.slice(-100).map((l) => ({ v: l.darts, at: l.at })), {
          roll: 5, best: 'min', fmtValue: (v) => v + ' lotek', labels: { value: 'lotki w wygranym legu', roll: 'średnia z 5', best: 'najkrótszy' },
        });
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
    let opp = 'solo', ppr = null;
    if (others.length === 1) {
      const o = others[0];
      if (o.cpuPPR != null) { opp = 'bot'; ppr = o.cpuPPR; } else opp = o.userId ? 'human' : 'guest';
    } else if (others.length > 1) opp = 'multi';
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

    let html = g.html + uiBox(
      '<table><tr><th>Rywal</th><th>Mecze</th><th>Legi</th><th>Moja śr.</th><th>Rywal</th></tr>' +
      keys.map((k) => {
        const a = groups[k];
        const ml = a.filter((d) => d.mw != null), mw = ml.filter((d) => d.mw).length;
        const lw = a.reduce((s, d) => s + d.lw, 0), lt = a.reduce((s, d) => s + d.lt, 0);
        const my = avg3(a.reduce((s, d) => s + d.pts, 0), a.reduce((s, d) => s + d.darts, 0));
        const op = avg3(a.reduce((s, d) => s + d.oPts, 0), a.reduce((s, d) => s + d.oDarts, 0));
        return '<tr><td>' + esc(k) + '</td><td>' + (ml.length ? mw + '/' + ml.length + ' <span style="color:#9ca3af">' + pct((mw / ml.length) * 100) + '</span>' : a.length) + '</td>' +
          '<td>' + lw + '/' + lt + ' <span style="color:#9ca3af">' + pct((lw / lt) * 100) + '</span></td><td><b>' + fx(my) + '</b></td><td>' + fx(op) + '</td></tr>';
      }).join('') + '</table>');

    // podpowiedź: z którym botem grać
    const bots = keys.filter((k) => groups[k][0].opp === 'bot').map((k) => {
      const a = groups[k], lw = a.reduce((s, d) => s + d.lw, 0), lt = a.reduce((s, d) => s + d.lt, 0);
      return { k, ppr: a[0].ppr, rate: lt ? lw / lt : 0, lt };
    }).filter((b) => b.lt >= 10);
    if (bots.length) {
      const easy = bots.filter((b) => b.rate >= 0.7), hard = bots.filter((b) => b.rate <= 0.3);
      html += '<div style="margin-top:8px;font-size:12px">' +
        (easy.length ? '✅ Za łatwe (≥ 70% legów): ' + easy.map((b) => '<b>' + esc(b.k) + '</b>').join(', ') + '. ' : '') +
        (hard.length ? '⚠️ Za trudne (≤ 30%): ' + hard.map((b) => '<b>' + esc(b.k) + '</b>').join(', ') + '. ' : '') +
        bots.filter((b) => b.rate > 0.3 && b.rate < 0.7).map((b) => esc(b.k) + ': wyrównany poziom (30–70% legów). ').join('') +
        '</div><div style="color:#9ca3af;font-size:11px">Ocena tylko dla botów z co najmniej 10 legami.</div>';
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
      ctx.buttons('range', range, [{ v: 'all', label: 'wszystko' }, { v: '30', label: '30 dni' }, { v: '7', label: '7 dni' }]);
    if (!recent.length) return html + '<div style="margin-top:8px">Brak meczów w tym okresie (albo dane jeszcze się pobierają).</div>';
    return html + (mode === 'doubles' ? heatDoubles(recent, ctx) : heatScoring(recent, ctx));
  },
});

const heatOk = (d) => d.coords && d.entry === 'detected';

function heatScoring(raws, ctx) {
  const aim = ctx.opt('aim', '20') === '19' ? 19 : 20;
  const side = aim === 20 ? [1, 5] : [3, 7];
  const all = [];
  for (const s of raws) if (s.variant === 'X01') for (const d of x01Darts(s, myPlayerIndex(s))) if (d.rem > 170 && heatOk(d)) all.push(d);
  const darts = all.filter((d) => (aim === 20 ? d.coords.y >= 0 : d.coords.y < 0));
  const up = all.filter((d) => d.coords.y >= 0).length;
  const head = ctx.buttons('aim', String(aim), [{ v: '20', label: 'góra / T20 (' + up + ')' }, { v: '19', label: 'dół / T19 (' + (all.length - up) + ')' }]);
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
  const color = (d) => (is(d, aim, 3) ? '#22c55e' : is(d, aim) ? '#3b82f6' : isSide(d) ? '#f59e0b' : '#f87171');
  const dir = (v, pos, neg) => (Math.abs(v) < 1 ? 'prosto' : fx(Math.abs(v), 0) + ' mm ' + (v > 0 ? pos : neg));

  return head + uiBox(
    uiBig(pct((treble / n) * 100), 'lotek w T' + aim + ' (' + treble + '/' + n + ', przy pozostałych > 170)') +
    '<table style="margin-top:6px"><tr><th>Pole</th><th>Lotki</th><th>%</th></tr>' +
    [['T' + aim, treble], ['cała ' + aim + ' (S/D/T)', any], [side.join(' albo '), sd], ['inne', n - any - sd - miss], ['pudło', miss]]
      .map(([l, v]) => '<tr><td>' + l + '</td><td>' + v + '</td><td>' + pct((v / n) * 100) + '</td></tr>').join('') + '</table>' +
    '<div style="margin-top:6px">Średnio względem środka T' + aim + ' (lotki ≤ 10 cm): <b>' + dir(mx, 'w prawo', 'w lewo') + '</b>, <b>' + dir(my, 'w górę', 'w dół') + '</b></div>' +
    '<div>Połowa lotek w promieniu <b>' + fx(r50, 0) + ' mm</b> od środka T' + aim + ', 80% w <b>' + fx(r80, 0) + ' mm</b></div>' +
    boardSvg(darts.slice(-500).map((d) => ({ x: d.coords.x, y: d.coords.y, color: color(d) }))) +
    '<div style="font-size:11px;color:#9ca3af"><span style="color:#22c55e">●</span> T' + aim + ' &nbsp;<span style="color:#3b82f6">●</span> ' + aim + ' &nbsp;<span style="color:#f59e0b">●</span> ' + side.join('/') + ' &nbsp;<span style="color:#f87171">●</span> inne · ostatnie ' + Math.min(500, n) + ' lotek. ' +
    'API nie podaje, w co celowałeś: górna połowa tarczy liczy się jako T20, dolna jako T19.</div>');
}

function heatDoubles(raws, ctx) {
  const src = ctx.opt('src', 'all');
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
  let html = ctx.buttons('src', src, [{ v: 'all', label: 'X01 + Bob\'s 27' }, { v: 'x01', label: 'tylko X01' }, { v: 'bobs', label: 'tylko Bob\'s 27' }]);
  const pos = att.filter(heatOk);
  if (!pos.length) return html + '<div style="margin-top:8px">Brak prób na double z pozycją lotki.</div>';

  const cls = (a) => {
    if (a.seg.multiplier === 2 && a.seg.number === a.n) return 'hit';
    const o = boardPolarOffset(a.coords, a.n, 2);
    if (o.r > BOARD_R.dOut) return 'out';
    if (o.r < BOARD_R.dIn) return 'in';
    return o.tan > 0 ? 'right' : 'left';
  };
  const tally = (list) => { const t = { hit: 0, in: 0, out: 0, left: 0, right: 0, n: list.length }; for (const a of list) t[cls(a)]++; return t; };
  const T = tally(pos);
  const p = (v, n) => pct((v / (n || 1)) * 100);
  const offs = pos.map((a) => boardPolarOffset(a.coords, a.n, 2));
  const nearO = offs.filter((o) => Math.hypot(o.rad, o.tan) <= 60); // dalsze lotki nie przesuwają średniej
  const mRad = mean(nearO.map((o) => o.rad)) || 0, mTan = mean(nearO.map((o) => o.tan)) || 0;

  html += uiBox(
    uiBig(p(T.hit, T.n), 'trafionych prób na double (' + T.hit + '/' + T.n + ' lotek z pozycją)') +
    '<table style="margin-top:6px"><tr><th>Pudło</th><th>Lotki</th><th>%</th></tr>' +
    [['do środka (pole pojedyncze)', T.in], ['poza tarczę', T.out], ['w bok – w lewo', T.left], ['w bok – w prawo', T.right]]
      .map(([l, v]) => '<tr><td>' + l + '</td><td>' + v + '</td><td>' + p(v, T.n) + '</td></tr>').join('') + '</table>' +
    '<div style="margin-top:6px">Średnio (lotki ≤ 6 cm od celu): <b>' + fx(Math.abs(mRad), 0) + ' mm ' + (mRad > 0 ? 'na zewnątrz' : 'do środka') + '</b>, <b>' + fx(Math.abs(mTan), 0) + ' mm ' + (mTan > 0 ? 'w prawo' : 'w lewo') + '</b></div>' +
    '<div style="color:#9ca3af;font-size:12px">Wszystkie próby nałożone na jeden double obrócony na górę tarczy („w prawo” = zgodnie z ruchem wskazówek).</div>' +
    doubleFrameSvg(pos.map((a, i) => ({ tan: offs[i].tan, rad: offs[i].rad, color: cls(a) === 'hit' ? '#22c55e' : '#3b82f6' })).slice(-500)));

  // per double
  const by = {};
  for (const a of pos) (by[a.n] = by[a.n] || []).push(a);
  const rows = Object.keys(by).map(Number).filter((n) => by[n].length >= 3).sort((a, b) => by[b].length - by[a].length);
  html += '<div style="margin-top:8px;padding-top:8px;border-top:1px solid #333;font-size:12px;color:#9ca3af">Per double (min. 3 lotki z pozycją):</div>' +
    '<table><tr><th>Pole</th><th>Lotki</th><th>Traf.</th><th>Środek</th><th>Poza</th><th>Bok</th></tr>' +
    rows.map((n) => { const t = tally(by[n]); return '<tr><td>D' + n + '</td><td>' + t.n + '</td><td><b>' + p(t.hit, t.n) + '</b></td><td>' + p(t.in, t.n) + '</td><td>' + p(t.out, t.n) + '</td><td>' + p(t.left + t.right, t.n) + '</td></tr>'; }).join('') +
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

  render(matches) {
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

    let html = uiBox(
      uiBig(pct(rate(legs)), 'udanych checkoutów (' + ok.length + '/' + legs.length + ' legów)') +
      '<div style="margin-top:6px">Ostatnie 20 legów: <b>' + pct(rate(legs.slice(-20))) + '</b> · Lotki na udany: <b>' + fx(mean(ok.map((l) => l.d))) + '</b></div>' +
      '<div>Skuteczność na double: <b>' + (co ? pct((coHit / co) * 100) : '–') + '</b> <span style="color:#9ca3af">(' + coHit + '/' + co + ')</span></div>' +
      (sessions.length >= 2 ? lineChart(sessions.slice(-60).map((x) => ({ v: Math.round(x.v), at: x.at })), { roll: 5, best: 'max', fmtValue: (v) => v + '%', labels: { value: '% udanych w sesji', roll: 'średnia z 5', best: 'najlepsza' } }) : ''));
    html += '<div style="margin-top:8px;padding-top:8px;border-top:1px solid #333;font-size:12px;color:#9ca3af">Według wartości checkoutu:</div>' +
      '<table><tr><th>Checkout</th><th>Legi</th><th>Udane</th><th>%</th></tr>' +
      keys.map((k) => '<tr><td>' + k + '</td><td>' + by[k].length + '</td><td>' + by[k].filter((l) => l.ok).length + '</td><td><b>' + pct(rate(by[k])) + '</b></td></tr>').join('') + '</table>';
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

  render(raws) {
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
    const weeks = 25, cell = 10, gap = 2;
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
    return uiBox(
      uiBig(cur + (cur === 1 ? ' dzień' : ' dni'), 'obecna seria dni z grą (najdłuższa: ' + best + ')', cur ? '#22c55e' : '#9ca3af') +
      '<table style="margin-top:6px"><tr><th></th><th>Ten tydzień</th><th>Poprzedni</th></tr>' +
      '<tr><td>Dni z grą</td><td><b>' + curW.n + '</b></td><td>' + prevW.n + '</td></tr>' +
      '<tr><td>Mecze</td><td><b>' + curW.matches + '</b></td><td>' + prevW.matches + '</td></tr>' +
      '<tr><td>Lotki</td><td><b>' + curW.darts + '</b></td><td>' + prevW.darts + '</td></tr>' +
      '<tr><td>Czas gry</td><td><b>' + hrs(curW.ms) + '</b></td><td>' + hrs(prevW.ms) + '</td></tr></table>' +
      svg +
      '<div style="font-size:11px;color:#9ca3af">Kolor = liczba lotek w dniu (najedź na kratkę). Razem: ' + sorted.length + ' dni, ' + raws.length + ' meczów, ' + totalDarts + ' lotek.</div>');
  },
});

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
    card('data', 'Twoje dane',
      '<div class="ads-tiles" style="margin:0 0 10px">' + tile('Mecze ze szczegółami', full.length, 'z ' + sum.count + ' na liście') + tile('Miejsce na dysku', size(sum.bytes)) + tile('Lista meczów', list && list.complete ? 'pełna' : 'do sprawdzenia', list && list.complete ? '' : 'przy Odśwież') + '</div>' +
      '<table><tr><th>Wariant</th><th>Mecze</th></tr>' + Object.keys(sum.byVariant).sort().map((k) => '<tr><td>' + esc(k) + '</td><td>' + sum.byVariant[k] + '</td></tr>').join('') + '</table>' +
      '<div class="ads-note" style="margin-top:8px">Zapytania API od otwarcia strony: ' + apiStats.count + (apiStats.last429 ? ' · ostatnie 429: ' + fmtDateTime(apiStats.last429) : '') +
      (lastSync ? ' · ostatnia synchronizacja: ' + fmtDateTime(lastSync.at) + ' (nowe: ' + lastSync.newMatches + (lastSync.pending ? ', zostało: ' + lastSync.pending : '') + ')' : '') + '</div>') +
    card('calc', 'Narzędzia',
      row('Kopia zapasowa', 'Zapisuje mecze i statystyki do pliku JSON w Pobranych.', '<button class="ads-btn" data-ads-action="export">' + icon('down', 15) + 'Eksportuj</button>') +
      row('Przywróć z kopii', 'Dopisuje mecze z pliku tego konta i przywraca zapisane w nim ustawienia.', '<label class="ads-btn">' + icon('up', 15) + 'Importuj<input type="file" class="ads-file" accept=".json,application/json" data-ads-change="import"></label>') +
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
  _t: { boardTargetXY, boardPolarOffset, boardAngle, x01MyLegs, x01Darts, bobsRounds, slimStats, getSetting, setSetting, syncAll, importBackup, exportBackup, hasConsent, setConsent, acceptWelcome, deleteMyData, welcomeText, autoSyncNow, UI_GROUPS, groupModules, showToast },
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

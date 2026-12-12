'use strict';
// KS STUDIO 서버 (Render용). 데이터를 저장하고, 로그인·스타더스트·구매·어드민 규칙을 서버에서 검사해요.
const http = require('http');
const crypto = require('crypto');
const makeStore = require('./store');

const PORT = process.env.PORT || 3000;
const ORIGIN = process.env.ALLOWED_ORIGINS || '*'; // 예: https://ywshin0527.github.io  (쉼표로 여러 개)
const ADMIN_ID = (process.env.ADMIN_ID || 'scp신jam67').toLowerCase();
const ADMINS = new Set((process.env.ADMINS || ADMIN_ID).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const START_COINS = 100;
const KART_REWARD_MAX = 10, KART_COOLDOWN_MS = +(process.env.KART_COOLDOWN_MS || 20000), KART_DAILY_MAX = +(process.env.KART_DAILY_MAX || 20);
const HOSTS = ['itch.io', 'github.io', 'vercel.app', 'netlify.app', 'pages.dev', 'onrender.com', 'scratch.mit.edu'];
const ID_RE = /^[a-z0-9_ㄱ-ㆎ가-힣]{2,16}$/;
const TOKEN_DAYS = 30;

let SECRET = process.env.TOKEN_SECRET || '';
if (!SECRET) { SECRET = crypto.randomBytes(32).toString('hex'); console.warn('[warn] TOKEN_SECRET 이 없어서 임시 키를 썼어요. 서버가 다시 켜지면 모두 로그아웃돼요.'); }

// 코드에 들어 있는 기념 이벤트(화면의 BUILTIN_DROPS와 같은 것)
const BUILTIN_DROPS = {
  launch500: { id: 'launch500', coins: 500, end: Date.UTC(2026, 11, 14, 23, 59, 59) - 9 * 36e5 },
};

const store = makeStore();
const C = {}; // C[col][id] = data
const COLS = ['accounts', 'wallets', 'games', 'likes', 'buys', 'reports', 'mines', 'posts', 'comments', 'drops'];
COLS.forEach((c) => { C[c] = {}; });
C.vouchers = {}; // 게임에서 쓰는 아이템 코드
C.chat = {}; // 수다방 채팅 (화면 데이터와 따로 저장해서, 새 글이 올 때마다 전체를 다시 받지 않게 해요)
let chatSeq = 0; const CHAT_MAX = 200;
let ver = 0;
const BOOT = crypto.randomBytes(4).toString('hex');

/* ───── 도우미 ───── */
const now = () => Date.now();
const rid = () => now().toString(36) + crypto.randomBytes(3).toString('hex');
const isAdmin = (u) => !!u && ADMINS.has(u);
function kst(d) { const k = new Date((d === undefined ? now() : d) + 9 * 36e5); return k.getUTCFullYear() + '-' + ('0' + (k.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + k.getUTCDate()).slice(-2); }
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const bad = (msg, code) => new HttpError(code || 400, msg);

async function put(col, id, data) { C[col][id] = data; ver++; await store.put(col, id, data); }
async function del(col, id) { delete C[col][id]; ver++; await store.del(col, id); }

function hashPw(pw, salt) { return crypto.scryptSync(pw, salt, 32).toString('hex'); }
function checkPw(acc, pw) {
  if (!acc || typeof pw !== 'string') return false;
  const a = Buffer.from(hashPw(pw, acc.salt), 'hex'), b = Buffer.from(acc.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function sign(u) {
  const acc = C.accounts[u];
  const body = Buffer.from(JSON.stringify({ u, pv: acc ? acc.pv || 0 : 0, exp: now() + TOKEN_DAYS * 864e5 })).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
}
function verify(tok) {
  if (typeof tok !== 'string') return '';
  const [body, mac] = tok.split('.');
  if (!body || !mac) return '';
  const ok = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (mac.length !== ok.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(ok))) return '';
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    const acc = C.accounts[p.u];
    if (!acc || p.exp < now() || (acc.pv || 0) !== (p.pv || 0)) return '';
    return p.u;
  } catch (e) { return ''; }
}

/* ───── 요청 제한 (메모리) ───── */
const hits = new Map(), fails = new Map();
function limit(map, key, max, ms) {
  const t = now(), a = (map.get(key) || []).filter((x) => t - x < ms);
  if (a.length >= max) { map.set(key, a); return false; }
  a.push(t); map.set(key, a); return true;
}
setInterval(() => { const t = now(); for (const m of [hits, fails]) for (const [k, a] of m) if (!a.some((x) => t - x < 600000)) m.delete(k); }, 60000).unref();

/* ───── 지갑 ───── */
const MASCOTS = ['bulbul', 'coini', 'doldol', 'gamdol', 'jjirit', 'banjjak', 'malang', 'hexa'];
/* ───── 마스코트 키우기 (다마고치) ───── */
const FOODS = {
  candy:  { n: '별사탕',        cost: 5,  bond: 2,  full: 30,  gift: 0.12 },
  cookie: { n: '별빛 쿠키',     cost: 15, bond: 7,  full: 55,  gift: 0.2 },
  cake:   { n: '은하수 케이크', cost: 40, bond: 22, full: 100, gift: 0.3 },
};
const FULL_HOURS = 10, FULL_BLOCK = 80;            // 배부름 100 → 0 까지 10시간, 80 이상이면 더 못 먹어요
const BOND_GIFT_EVERY = 30;                        // 호감도 30마다 확정 선물
function fullness(w) { return Math.max(0, (w.fed || 0) - (now() - (w.fedAt || 0)) / 36e5 * (100 / FULL_HOURS)); }
/* ───── 아이템 상점 (게임 안에서 쓰는 아이템) ───── */
const ITEMS = {
  skincase:   { game: 'SHOTTER', n: '스킨 케이스',       cost: 200 },
  ticket_ltd: { game: 'CATWAR',  n: '한정 뽑기 티켓',    cost: 100 },
  ticket:     { game: 'CATWAR',  n: '일반 뽑기 티켓',    cost: 30 },
};
const VOUCHER_MS = 7 * 864e5;
function newWallet(id) { return { coins: START_COINS, name: id, claims: {} }; }
function wallet(u) { const w = C.wallets[u]; if (!w) throw bad('지갑이 없어요', 404); return w; }
function mineRecord(w, n) {
  const t = kst(), y = kst(now() - 864e5);
  if (w.lastMine !== t) { w.streak = w.lastMine === y ? (w.streak || 0) + 1 : 1; w.lastMine = t; }
  const bonus = Math.min(Math.max((w.streak || 1) - 1, 0), 5);
  w.coins += n + bonus; w.mined = (w.mined || 0) + n + bonus;
  return bonus;
}

/* ───── 화면에 내려 줄 데이터 ───── */
function list(col) { return Object.keys(C[col]).map((id) => Object.assign({}, C[col][id], { id })); }
function snapshot(u) {
  const admin = isAdmin(u);
  const buys = list('buys').filter((b) => admin || b.u === u);
  const bought = new Set(buys.map((b) => b.g));
  const games = list('games').map((g) => {
    if (g.price && !(admin || g.owner === u || bought.has(g.id))) { const c = Object.assign({}, g); delete c.url; return c; } // 낸 사람만 주소를 봐요
    return g;
  });
  const wallets = list('wallets').filter((w) => admin || w.id === u);
  return {
    me: { uid: u, admin },
    games, likes: list('likes'), buys,
    reports: admin ? list('reports') : [],
    mines: list('mines'), posts: list('posts'), comments: list('comments'), drops: list('drops'),
    wallets,
    accounts: admin ? list('accounts').map((a) => ({ id: a.id, created: a.created })) : [],
  };
}

/* ───── 규칙: 문서 만들기 / 지우기 ───── */
function validHost(url) {
  let h; try { h = new URL(url).hostname; } catch (e) { return false; }
  return HOSTS.some((x) => h === x || h.endsWith('.' + x));
}
async function createDoc(u, col, id, d) {
  const admin = isAdmin(u);
  if (!d || typeof d !== 'object') throw bad('내용이 올바르지 않아요');
  if (col === 'likes') {
    const g = str(d.g, 80); if (!C.games[g] && !isBuiltinGame(g)) throw bad('없는 게임이에요');
    return put('likes', g + '__' + u, { g, u });
  }
  if (id && C[col][id] && col !== 'likes') throw bad('이미 있어요', 409);
  id = id || rid();
  if (!/^[\w-]{1,40}$/.test(id)) id = rid();
  if (col === 'reports') {
    const g = str(d.g, 80); if (!C.games[g]) throw bad('없는 게임이에요');
    return put('reports', id, { g, u, reason: str(d.reason, 200), created: now() });
  }
  if (col === 'posts') {
    const title = str(d.title, 60); if (!title) throw bad('제목을 적어 주세요');
    return put('posts', id, { title, body: str(d.body, 2000), author: u, authorName: wallet(u).name, notice: !!(admin && d.notice), created: now() });
  }
  if (col === 'comments') {
    if (!C.posts[d.p] && !isBuiltinPost(d.p)) throw bad('없는 글이에요');
    const text = str(d.text, 200); if (!text) throw bad('내용이 없어요');
    return put('comments', id, { p: String(d.p), u, name: wallet(u).name, text, created: now() });
  }
  if (col === 'mines') {
    if (!admin) throw bad('어드민만 할 수 있어요', 403);
    const name = str(d.name, 30), url = str(d.url, 300); if (!name || !/^https:\/\//.test(url)) throw bad('이름과 https 주소가 필요해요');
    return put('mines', id, { name, sub: str(d.sub, 60), url, coins: Math.max(1, Math.min(1000, Math.floor(+d.coins || 0))), created: now() });
  }
  if (col === 'drops') {
    if (!admin) throw bad('어드민만 할 수 있어요', 403);
    const coins = Math.max(1, Math.min(10000, Math.floor(+d.coins || 0)));
    const end = +d.end > 0 ? +d.end : 0; if (end && end < now()) throw bad('종료 날짜가 이미 지났어요');
    return put('drops', id, { title: str(d.title, 40) || '스타더스트 선물', coins, created: now(), by: u, end, msg: str(d.msg, 150) });
  }
  if (col === 'games') return createGame(u, id, d);
  throw bad('지원하지 않는 요청이에요', 404);
}
function isBuiltinGame(id) { return ['island', 'shotter', 'prophecy', 'catwar', 'military'].indexOf(id) >= 0; }
function isBuiltinPost(id) { return id === 'launch-notice'; }

async function createGame(u, id, d) {
  const admin = isAdmin(u);
  const name = str(d.name, 30), url = str(d.url, 300), logo = typeof d.logo === 'string' ? d.logo : '';
  if (!name) throw bad('게임 이름을 적어 주세요');
  if (!/^https:\/\//.test(url)) throw bad('https:// 로 시작하는 주소를 넣어 주세요');
  if (!admin && !validHost(url)) throw bad('올릴 수 있는 곳: ' + HOSTS.join(' · '));
  if (!/^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(logo) || logo.length > 90000) throw bad('로고 그림을 확인해 주세요');
  const age = [0, 12, 15].indexOf(+d.age) >= 0 ? +d.age : 0;
  const price = [0, 10, 30, 50, 100, 200, 500].indexOf(+d.price) >= 0 ? +d.price : 0;
  const mine = Object.keys(C.games).filter((k) => C.games[k].owner === u).length;
  if (!admin && mine >= 20) throw bad('올릴 수 있는 게임은 20개까지예요');
  const official = admin && !!d.official;
  return put('games', id, { name, sub: str(d.sub, 60), descr: str(d.descr, 1000), url, logo, age, price, owner: u, ownerName: official ? 'KS STUDIO' : wallet(u).name, official, plays: 0, created: now() });
}

async function removeGameData(id) {
  for (const k of Object.keys(C.likes)) if (C.likes[k].g === id) await del('likes', k);
  for (const k of Object.keys(C.buys)) if (C.buys[k].g === id) await del('buys', k);
  for (const k of Object.keys(C.reports)) if (C.reports[k].g === id) await del('reports', k);
  await del('games', id);
}
async function deleteDoc(u, col, id) {
  const admin = isAdmin(u), d = C[col] && C[col][id];
  if (!d) return;
  if (col === 'likes') { if (!id.endsWith('__' + u) && !admin) throw bad('내 것이 아니에요', 403); return del('likes', id); }
  if (col === 'reports' || col === 'mines' || col === 'drops') { if (!admin) throw bad('어드민만 할 수 있어요', 403); return del(col, id); }
  if (col === 'comments') { if (!admin && d.u !== u) throw bad('내 것이 아니에요', 403); return del('comments', id); }
  if (col === 'posts') {
    if (!admin && d.author !== u) throw bad('내 것이 아니에요', 403);
    for (const k of Object.keys(C.comments)) if (C.comments[k].p === id) await del('comments', k);
    return del('posts', id);
  }
  if (col === 'games') { if (!admin && d.owner !== u) throw bad('내 게임이 아니에요', 403); return removeGameData(id); }
  throw bad('지원하지 않는 요청이에요', 404);
}
async function removeAccount(id) {
  for (const k of Object.keys(C.likes)) if (C.likes[k].u === id) await del('likes', k);
  for (const k of Object.keys(C.buys)) if (C.buys[k].u === id) await del('buys', k);
  for (const k of Object.keys(C.games)) if (C.games[k].owner === id) await removeGameData(k);
  await del('wallets', id); await del('accounts', id);
}

/* ───── 요청 처리 ───── */
async function route(req, method, path, q, body, u, ip) {
  const need = () => { if (!u) throw bad('로그인이 필요해요', 401); return u; };
  const adm = () => { need(); if (!isAdmin(u)) throw bad('어드민만 할 수 있어요', 403); return u; };
  const ok = (extra) => Object.assign({ ok: true, v: BOOT + ':' + ver }, extra || {});

  if (method === 'GET' && path === '/api/ping') return { ok: true };
  if (method === 'GET' && path === '/api/data') {
    const cur = BOOT + ':' + ver;
    if (q.get('v') === cur) return { v: cur, same: true };
    return { v: cur, data: snapshot(u) };
  }

  if (method === 'POST' && (path === '/api/signup' || path === '/api/login')) {
    const id = str(body.id, 16).toLowerCase(), pw = typeof body.pw === 'string' ? body.pw : '';
    if (!limit(fails, ip + '|' + id, 10, 600000)) throw bad('잠시 후에 다시 해 주세요', 429);
    if (path === '/api/signup') {
      if (!ID_RE.test(id)) throw bad('아이디는 2~16자 (글자·숫자·_)로 만들어 주세요');
      if (pw.length < 4 || pw.length > 40) throw bad('비밀번호는 4자 이상이에요');
      if (ADMINS.has(id)) throw bad('쓸 수 없는 아이디예요', 403);
      if (C.accounts[id]) throw bad('이미 있는 아이디예요', 409);
      const salt = crypto.randomBytes(8).toString('hex');
      await put('accounts', id, { salt, hash: hashPw(pw, salt), created: now(), pv: 0 });
      await put('wallets', id, newWallet(id));
      return ok({ token: sign(id), uid: id });
    }
    const acc = C.accounts[id];
    if (!acc || !checkPw(acc, pw)) throw bad('아이디나 비밀번호가 틀렸어요', 401);
    return ok({ token: sign(id), uid: id });
  }

  if (method === 'POST' && path === '/api/doc') { need(); await createDoc(u, str(body.col, 20), str(body.id, 40), body.data); return ok(); }
  if (method === 'DELETE' && path.startsWith('/api/doc/')) {
    need(); const [, , , col, id] = path.split('/'); await deleteDoc(u, decodeURIComponent(col || ''), decodeURIComponent(id || '')); return ok();
  }

  if (method === 'POST' && path === '/api/play') {
    const g = C.games[str(body.g, 80)];
    if (g && u && limit(hits, 'play|' + u + '|' + g.id, 1, 30000)) { g.plays = (g.plays || 0) + 1; await put('games', body.g, g); }
    return ok();
  }
  if (method === 'POST' && path === '/api/buy') {
    need(); const id = str(body.g, 80), g = C.games[id];
    if (!g || !g.price) throw bad('살 수 없는 게임이에요');
    if (g.owner === u || C.buys[id + '__' + u]) return ok();
    const w = wallet(u); if (w.coins < g.price) throw bad('스타더스트가 모자라요');
    w.coins -= g.price; const ow = C.wallets[g.owner]; if (ow) { ow.coins += g.price; await put('wallets', g.owner, ow); }
    await put('wallets', u, w); await put('buys', id + '__' + u, { g: id, u, t: now() });
    return ok();
  }
  if (method === 'POST' && path === '/api/claim-drop') {
    need(); const id = str(body.id, 40), d = C.drops[id] ? Object.assign({ id }, C.drops[id]) : BUILTIN_DROPS[id];
    if (!d) throw bad('없는 이벤트예요', 404);
    if (d.end && d.end < now()) throw bad('이벤트가 끝났어요');
    const w = wallet(u); w.claims = w.claims || {};
    if (w.claims['drop_' + id]) throw bad('이미 받았어요', 409);
    w.claims['drop_' + id] = true; w.coins += d.coins; await put('wallets', u, w);
    return ok({ coins: d.coins });
  }
  if (method === 'POST' && path === '/api/claim-mine') {
    need(); const id = str(body.id, 40), m = C.mines[id]; if (!m) throw bad('없는 채굴장이에요', 404);
    const w = wallet(u); w.claims = w.claims || {};
    if (w.claims[id] === kst()) throw bad('오늘은 이미 받았어요. 내일 또 오세요!', 409);
    w.claims[id] = kst(); const bonus = mineRecord(w, m.coins); await put('wallets', u, w);
    return ok({ coins: m.coins, bonus, streak: w.streak });
  }
  if (method === 'POST' && path === '/api/reward') { // 카트 레이스 클리어 (결과는 브라우저가 알려 주는 값이라 횟수를 제한해요)
    need(); const n = Math.floor(+body.n || 0); if (n < 1 || n > KART_REWARD_MAX) throw bad('보상 값이 올바르지 않아요');
    if (!limit(hits, 'kart|' + u, 1, KART_COOLDOWN_MS)) throw bad('조금 뒤에 다시 받을 수 있어요', 429);
    const w = wallet(u); w.kart = w.kart && w.kart.d === kst() ? w.kart : { d: kst(), n: 0 };
    if (w.kart.n >= KART_DAILY_MAX) throw bad('오늘 받을 수 있는 카트 보상을 다 받았어요', 429);
    w.kart.n++; const bonus = mineRecord(w, n); await put('wallets', u, w);
    return ok({ bonus, streak: w.streak });
  }
  if (method === 'POST' && path === '/api/rename') {
    need(); const name = str(body.name, 16); if (!name) throw bad('이름을 적어 주세요');
    const w = wallet(u); w.name = name; await put('wallets', u, w); return ok();
  }
  if (method === 'GET' && path === '/api/chat') {
    const after = Math.max(0, Math.floor(+q.get('after') || 0));
    const msgs = Object.keys(C.chat).map((id) => C.chat[id]).filter((m) => m.s > after).sort((a, b) => a.s - b.s).slice(-100);
    return { ok: true, seq: chatSeq, msgs };
  }
  if (method === 'POST' && path === '/api/chat') {
    need(); if (!limit(hits, 'chat|' + u, 6, 10000)) throw bad('조금 천천히 보내 주세요', 429);
    const text = str(body.text, 200).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) throw bad('내용을 적어 주세요');
    const w = wallet(u), id = rid(), m = { id, s: ++chatSeq, t: now(), u, n: str(w.name, 16) || u, m: MASCOTS.includes(w.mascot) ? w.mascot : '', text };
    C.chat[id] = m; await store.put('chat', id, m);
    const ids = Object.keys(C.chat);
    if (ids.length > CHAT_MAX) for (const k of ids.sort((a, b) => C.chat[a].s - C.chat[b].s).slice(0, ids.length - CHAT_MAX)) { delete C.chat[k]; await store.del('chat', k); }
    return { ok: true, msg: m };
  }
  if (method === 'POST' && path === '/api/chat/delete') {
    need(); const m = C.chat[str(body.id, 40)]; if (!m) throw bad('없는 메시지예요', 404);
    if (m.u !== u && !isAdmin(u)) throw bad('내 메시지가 아니에요', 403);
    delete C.chat[m.id]; await store.del('chat', m.id); return { ok: true };
  }
  if (method === 'POST' && path === '/api/mascot') {
    need(); const id = str(body.id, 20); if (!MASCOTS.includes(id)) throw bad('없는 마스코트예요');
    const w = wallet(u); w.mascot = id; await put('wallets', u, w); return ok();
  }
  if (method === 'POST' && path === '/api/shop-buy') {
    need(); if (!limit(hits, 'shop|' + u, 30, 60000)) throw bad('잠시 후에 다시 해 주세요', 429);
    const id = str(body.item, 20), it = ITEMS[id]; if (!it) throw bad('없는 아이템이에요');
    const qty = Math.floor(+body.qty || 1); if (qty < 1 || qty > 10) throw bad('한 번에 1~10개까지 살 수 있어요');
    const w = wallet(u), cost = it.cost * qty; if (w.coins < cost) throw bad('스타더스트가 모자라요');
    w.coins -= cost; w.items = w.items || {}; w.items[id] = (w.items[id] || 0) + qty;
    await put('wallets', u, w); return ok({ coins: w.coins, count: w.items[id] });
  }
  if (method === 'POST' && path === '/api/item-code') {
    need(); if (!limit(hits, 'icode|' + u, 20, 60000)) throw bad('잠시 후에 다시 해 주세요', 429);
    const id = str(body.item, 20), it = ITEMS[id]; if (!it) throw bad('없는 아이템이에요');
    const w = wallet(u); if (!(w.items && w.items[id] > 0)) throw bad('가진 아이템이 없어요');
    w.items[id] -= 1; await put('wallets', u, w);
    const code = 'KS-' + crypto.randomBytes(5).toString('hex').toUpperCase();
    const v = { u, item: id, t: now(), used: 0 }; C.vouchers[code] = v; await store.put('vouchers', code, v);
    return ok({ code, item: id, expires: v.t + VOUCHER_MS });
  }
  if (method === 'POST' && path === '/api/voucher/redeem') { // 게임이 부르는 곳: 로그인 없이 코드로만 확인해요
    if (!limit(hits, 'redeem|' + ip, 60, 60000)) throw bad('잠시 후에 다시 해 주세요', 429);
    const code = str(body.code, 20).toUpperCase().trim(), v = C.vouchers[code];
    if (!v) throw bad('없는 코드예요', 404);
    if (v.used) throw bad('이미 쓴 코드예요', 409);
    if (now() - v.t > VOUCHER_MS) throw bad('기간이 지난 코드예요', 410);
    const it = ITEMS[v.item], gm = str(body.game, 20).toUpperCase();
    if (gm && gm !== it.game) throw bad('이 코드는 ' + it.game + ' 게임에서 쓰는 코드예요', 400); // 다른 게임이면 코드를 쓴 걸로 치지 않아요
    v.used = now(); await store.put('vouchers', code, v);
    return { ok: true, item: v.item, game: it.game, name: it.n, user: v.u };
  }
  if (method === 'POST' && path === '/api/mascot-feed') {
    need(); if (!limit(hits, 'feed|' + u, 20, 60000)) throw bad('잠시 후에 다시 해 주세요', 429);
    const f = FOODS[str(body.food, 10)]; if (!f) throw bad('없는 먹이예요');
    const w = wallet(u); if (!MASCOTS.includes(w.mascot)) throw bad('마스코트를 먼저 골라 주세요');
    const cur = fullness(w); if (cur >= FULL_BLOCK) throw bad('배불러서 지금은 못 먹어요. 조금 있다가 줘요');
    if (w.coins < f.cost) throw bad('스타더스트가 모자라요');
    w.coins -= f.cost; w.fed = Math.min(100, cur + f.full); w.fedAt = now();
    const before = w.bond || 0; w.bond = Math.min(before + f.bond, 99999);
    let gift = 0, kind = '';
    if (Math.floor(w.bond / BOND_GIFT_EVERY) > Math.floor(before / BOND_GIFT_EVERY)) { gift = 20 + 10 * Math.min(Math.floor(w.bond / BOND_GIFT_EVERY), 8); kind = 'milestone'; }
    else if (Math.random() < f.gift) { gift = Math.max(1, Math.round(f.cost * (0.5 + Math.random()))); kind = 'lucky'; }
    if (gift) { w.coins += gift; w.gifts = (w.gifts || 0) + 1; }
    await put('wallets', u, w);
    return ok({ bond: w.bond, full: Math.round(w.fed), gift, kind, coins: w.coins });
  }
  if (method === 'POST' && path === '/api/mascot-love') {
    need(); if (!limit(hits, 'love|' + u, 40, 60000)) throw bad('잠시 후에 다시 해 주세요', 429);
    const n = Math.max(1, Math.min(3, Math.floor(+body.n || 1)));
    const w = wallet(u); w.mlove = Math.min((w.mlove || 0) + n, 99999); await put('wallets', u, w); return ok({ love: w.mlove });
  }
  if (method === 'POST' && path === '/api/change-password') {
    need(); const pw = typeof body.pw === 'string' ? body.pw : '';
    if (!limit(fails, 'pw|' + u, 10, 600000)) throw bad('잠시 후에 다시 해 주세요', 429);
    if (!checkPw(C.accounts[u], body.old)) throw bad('지금 비밀번호가 틀렸어요', 403);
    if (pw.length < 4 || pw.length > 40) throw bad('새 비밀번호는 4자 이상이에요');
    const a = C.accounts[u]; a.salt = crypto.randomBytes(8).toString('hex'); a.hash = hashPw(pw, a.salt); a.pv = (a.pv || 0) + 1;
    await put('accounts', u, a); return ok({ token: sign(u) });
  }
  if (method === 'POST' && path === '/api/delete-account') {
    need(); if (isAdmin(u)) throw bad('어드민 계정은 지울 수 없어요', 403);
    if (!limit(fails, 'pw|' + u, 10, 600000)) throw bad('잠시 후에 다시 해 주세요', 429);
    if (!checkPw(C.accounts[u], body.pw)) throw bad('비밀번호가 틀렸어요', 403);
    await removeAccount(u); return ok();
  }

  /* 어드민 */
  if (method === 'POST' && path === '/api/admin/give') {
    adm(); const id = str(body.id, 16), w = C.wallets[id]; if (!w) throw bad('없는 사람이에요', 404);
    w.coins += Math.max(1, Math.min(10000, Math.floor(+body.coins || 100))); await put('wallets', id, w); return ok();
  }
  if (method === 'POST' && path === '/api/admin/gift-all') {
    adm(); const c = Math.max(1, Math.min(10000, Math.floor(+body.coins || 0)));
    for (const id of Object.keys(C.wallets)) { C.wallets[id].coins += c; await put('wallets', id, C.wallets[id]); }
    await put('posts', rid(), { title: '🎁 ' + (str(body.title, 40) || '스타더스트 선물'), body: '모두에게 스타더스트 ' + c + '개를 드렸어요!', author: u, authorName: 'KS STUDIO', notice: true, created: now() });
    return ok();
  }
  if (method === 'POST' && path === '/api/admin/reset-password') {
    adm(); const id = str(body.id, 16), pw = typeof body.pw === 'string' ? body.pw : '', a = C.accounts[id];
    if (!a) throw bad('없는 사람이에요', 404); if (pw.length < 4 || pw.length > 40) throw bad('4자 이상으로 적어 주세요');
    a.salt = crypto.randomBytes(8).toString('hex'); a.hash = hashPw(pw, a.salt); a.pv = (a.pv || 0) + 1; await put('accounts', id, a); return ok();
  }
  if (method === 'POST' && path === '/api/admin/delete-account') {
    adm(); const id = str(body.id, 16); if (isAdmin(id)) throw bad('어드민 계정은 지울 수 없어요', 403); await removeAccount(id); return ok();
  }
  if (method === 'POST' && path === '/api/admin/official') {
    adm(); const g = C.games[str(body.g, 80)]; if (!g) throw bad('없는 게임이에요', 404);
    g.official = !!body.official; if (g.official) g.ownerName = 'KS STUDIO'; await put('games', body.g, g); return ok();
  }
  if (method === 'GET' && path === '/api/admin/export') { adm(); return { docs: COLS.flatMap((col) => Object.keys(C[col]).map((id) => ({ col, id, data: C[col][id] }))) }; }
  if (method === 'POST' && path === '/api/admin/import') { // 백업 파일 불러오기 (같은 id는 덮어써요)
    adm(); const docs = Array.isArray(body.docs) ? body.docs : []; let n = 0;
    for (const d of docs) if (d && COLS.indexOf(d.col) >= 0 && typeof d.id === 'string' && d.data && typeof d.data === 'object') { await put(d.col, d.id, d.data); n++; }
    return ok({ count: n });
  }
  throw bad('없는 주소예요', 404);
}

function cors(req, res) {
  const o = req.headers.origin, allow = ORIGIN.split(',').map((s) => s.trim());
  if (ORIGIN === '*') res.setHeader('Access-Control-Allow-Origin', '*');
  else if (o && allow.indexOf(o) >= 0) { res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Vary', 'Origin'); }
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '86400');
}

const server = http.createServer((req, res) => {
  cors(req, res);
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('ksstudio server ok'); }
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const auth0 = req.headers.authorization || '';
  const big = url.pathname === '/api/admin/import'; // 백업 불러오기만 큰 요청을 받고, 어드민만 보낼 수 있어요
  if (big && !isAdmin(verify(auth0.startsWith('Bearer ') ? auth0.slice(7) : ''))) { send(403, { ok: false, error: '어드민만 할 수 있어요' }); return req.resume(); }
  const maxBody = big ? 2e7 : 3e5;
  let size = 0; const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > maxBody) { req.destroy(); } else chunks.push(c); });
  req.on('end', async () => {
    try {
      if (req.method !== 'GET' && !limit(hits, 'w|' + ip, 120, 60000)) throw bad('요청이 너무 많아요', 429);
      let body = {};
      if (chunks.length) { try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch (e) { throw bad('요청 형식이 올바르지 않아요'); } }
      const auth = req.headers.authorization || '', u = verify(auth.startsWith('Bearer ') ? auth.slice(7) : '');
      send(200, await route(req, req.method, url.pathname, url.searchParams, body || {}, u, ip));
    } catch (e) {
      if (e instanceof HttpError) send(e.code, { ok: false, error: e.message });
      else { console.error(e); send(500, { ok: false, error: '서버에 문제가 생겼어요' }); }
    }
  });
});

async function boot() {
  const rows = await store.load();
  rows.forEach((r) => { if (C[r.col]) C[r.col][r.id] = typeof r.data === 'string' ? JSON.parse(r.data) : r.data; });
  for (const k of Object.keys(C.chat)) chatSeq = Math.max(chatSeq, C.chat[k].s || 0);
  if (ADMIN_PASSWORD && !C.accounts[ADMIN_ID]) {
    const salt = crypto.randomBytes(8).toString('hex');
    await put('accounts', ADMIN_ID, { salt, hash: hashPw(ADMIN_PASSWORD, salt), created: now(), pv: 0 });
    await put('wallets', ADMIN_ID, newWallet(ADMIN_ID));
    console.log('어드민 계정을 만들었어요: ' + ADMIN_ID);
  } else if (!C.accounts[ADMIN_ID]) console.warn('[warn] ADMIN_PASSWORD 가 없어서 어드민 계정이 아직 없어요.');
  await new Promise((r) => server.listen(PORT, r));
  console.log('ksstudio server on ' + PORT + ' · store=' + store.kind + ' · docs=' + rows.length);
}
if (require.main === module) boot().catch((e) => { console.error(e); process.exit(1); });
module.exports = { boot, server, C, store };

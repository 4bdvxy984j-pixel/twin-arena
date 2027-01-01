// THE TWIN ARENA — device-cookie pass boot test (2026-12-01).
// Runnable:  node scripts/device-boot-test.mjs
// Env: GK_MEMBERSHIP_SECRET (default: a test value), HUB_URL (optional:
// point the Arena boots at an external hub implementing the design
// contract instead of the in-script mock — the fixture member below
// must exist there: ada@example.com / 'correct horse battery', key
// GK-KEY-ADA-0001, mid hubada001, rank PAID ×10, device dev-ada-001).
//
// Boots THREE Arenas on scratch DATA_DIRs (never the live data dir):
//   A armed    — mock hub whose signed terms carry features.deviceCookie
//   B stage2   — mock hub whose terms do NOT (the pass never arms)
//   C hub-down — hub URL is a dead port (fail-open proof)
// and extends the Stage 2 mock-hub boot test (5/5) with the device
// suite: relay landings, the bounce, forged/stale/replayed passes,
// the standing door, the device re-check, and not-armed purity.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = process.env.GK_MEMBERSHIP_SECRET || 'twin-device-test-secret';
const MEMBER = { id: 'hubada001', email: 'ada@example.com', password: 'correct horse battery', key: 'GK-KEY-ADA-0001', rank: 'PAID', mult: 10, device: 'dev-ada-001' };

let passed = 0, failed = 0;
function check(name, cond, evidence) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${evidence !== undefined ? '  — ' + evidence : ''}`);
  if (cond) passed++; else failed++;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function stableStringify(x) {
  if (x === null || typeof x !== 'object') return JSON.stringify(x);
  if (Array.isArray(x)) return '[' + x.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(x).sort().map(k => JSON.stringify(k) + ':' + stableStringify(x[k])).join(',') + '}';
}
const sign = (obj) => crypto.createHmac('sha256', SECRET).update(stableStringify(obj)).digest('hex');
function signed(obj) { const o = { ...obj }; o.sig = sign(o); return o; }
function passFor(prefix, payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return data + '.' + crypto.createHmac('sha256', SECRET).update(prefix + data).digest('hex');
}

// ---------- the mock hub ----------
function startMockHub(featuresOn) {
  return new Promise((resolve) => {
    const tickets = new Map();
    const revoked = new Set();
    const mint = (ageMs = 0) => passFor('gk-mint.', {
      mid: MEMBER.id, email: MEMBER.email, rank: MEMBER.rank, mult: MEMBER.mult, badges: [],
      house: 'twin', device: MEMBER.device, iat: Date.now() - ageMs, jti: crypto.randomBytes(8).toString('hex'),
    });
    const memberJson = { id: MEMBER.id, email: MEMBER.email, rank: MEMBER.rank, paidMultiplier: MEMBER.mult, keyId: '0123abcdef', status: 'ACTIVE' };
    const termsJson = { version: 3, updatedAt: new Date().toISOString(), multipliers: { FREE: 1, PAID: 10, HOST: 10, ADMIN: null } };
    const srv = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://hub');
      const json = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const readBody = () => new Promise(r => { const c = []; req.on('data', x => c.push(x)); req.on('end', () => r(Buffer.concat(c).toString('utf8'))); });
      (async () => {
        if (url.pathname === '/__test__/signin') { res.writeHead(200, { 'Set-Cookie': 'gk_sess=hubsess-ada-token; Path=/; HttpOnly' }); return res.end('ok'); }
        if (url.pathname === '/__test__/mint') return json(200, { mint: mint(Number(url.searchParams.get('age') || 0)) });
        if (url.pathname === '/__test__/revoke') { const b = JSON.parse(await readBody() || '{}'); revoked.add(String(b.device || '')); return json(200, { ok: true }); }
        // Browser roads (land / check / begin) carry no house secret —
        // the ticket and the device cookie are their credentials.
        if (url.pathname === '/__gk/sso/land') {
          const ticket = url.searchParams.get('ticket') || '';
          const ret = url.searchParams.get('return') || '';
          if (!tickets.delete(ticket) || !ret) { res.writeHead(400); return res.end('bad ticket'); }
          res.writeHead(302, { 'Set-Cookie': 'gk_sess=hubsess-ada-token; Path=/; HttpOnly', Location: ret + (ret.includes('?') ? '&' : '?') + 'gk_mint=' + mint() });
          return res.end();
        }
        if (url.pathname === '/__gk/sso/check') {
          const ret = url.searchParams.get('return') || '';
          const hasSess = String(req.headers.cookie || '').includes('gk_sess=hubsess-ada-token');
          const loc = hasSess
            ? ret + (ret.includes('?') ? '&' : '?') + 'gk_mint=' + mint()
            : ret + (ret.includes('?') ? '&' : '?') + 'gk_guest=' + passFor('gk-guest.', { house: 'twin', iat: Date.now() });
          res.writeHead(302, { Location: loc });
          return res.end();
        }
        if (url.pathname === '/__gk/sso/begin') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<h1>hub sign-in fixture</h1>'); }
        if (req.headers['x-gk-house-secret'] !== SECRET) return json(401, { ok: false, error: 'unauthorized' });
        if (url.pathname === '/__gk/api/membership/terms') {
          return json(200, signed({ ok: true, terms: termsJson, features: { deviceCookie: featuresOn }, issuedAt: new Date().toISOString() }));
        }
        if (url.pathname === '/__gk/api/membership/verify' && req.method === 'POST') {
          const b = JSON.parse(await readBody() || '{}');
          if (b.device) return json(200, signed({ ok: true, device: String(b.device), alive: !revoked.has(String(b.device)), issuedAt: new Date().toISOString() }));
          if (b.key === MEMBER.key) return json(200, signed({ ok: true, member: memberJson, terms: termsJson, issuedAt: new Date().toISOString() }));
          return json(200, signed({ ok: false, error: 'no member matched', issuedAt: new Date().toISOString() }));
        }
        if (url.pathname === '/__gk/api/membership/auth' && req.method === 'POST') {
          const b = JSON.parse(await readBody() || '{}');
          const okCreds = b.house === 'twin' && ((b.method === 'password' && b.email === MEMBER.email && b.password === MEMBER.password) || (b.method === 'key' && b.key === MEMBER.key));
          if (!okCreds) return json(200, signed({ ok: false, error: 'credentials refused', issuedAt: new Date().toISOString() }));
          const ticket = crypto.randomBytes(16).toString('hex');
          tickets.set(ticket, true);
          return json(200, signed({ ok: true, member: memberJson, terms: termsJson, ticket, issuedAt: new Date().toISOString() }));
        }
        res.writeHead(404); res.end('mock hub: no such road');
      })().catch(e => { res.writeHead(500); res.end(String(e && e.message)); });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, url: `http://127.0.0.1:${srv.address().port}` }));
  });
}

// ---------- tiny client with a cookie jar ----------
class Jar {
  constructor() { this.c = new Map(); }
  absorb(res) {
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const line of set) {
      const [pair] = line.split(';');
      const i = pair.indexOf('=');
      if (i <= 0) continue;
      const name = pair.slice(0, i).trim(), value = pair.slice(i + 1).trim();
      if (value === '') this.c.delete(name); else this.c.set(name, value);
    }
  }
  header() { return [...this.c.entries()].map(([k, v]) => `${k}=${v}`).join('; '); }
  has(name) { return this.c.has(name); }
}
const DOC = { 'sec-fetch-dest': 'document', accept: 'text/html,application/xhtml+xml' };
async function req(jar, url, opts = {}) {
  const headers = { ...(opts.doc ? DOC : {}), ...(opts.headers || {}) };
  if (jar && jar.header()) headers.cookie = jar.header();
  const res = await fetch(url, { method: opts.method || 'GET', headers, body: opts.body, redirect: 'manual' });
  if (jar) jar.absorb(res);
  const text = await res.text();
  return { status: res.status, location: res.headers.get('location'), text };
}
async function follow(jar, first, startUrl, max = 8) {
  let r = first;
  let current = startUrl || 'http://x/';
  for (let i = 0; i < max && r.status >= 300 && r.status < 400 && r.location; i++) {
    current = new URL(r.location, current).href;
    r = await req(jar, current, { doc: true });
  }
  return r;
}
const form = (obj) => ({ headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(obj).toString() });

// ---------- arena boots ----------
const freePort = () => new Promise(r => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
async function bootArena(hubUrl, extraEnv = {}) {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-device-scratch-'));
  const env = { ...process.env, PORT: String(port), DATA_DIR: dataDir, GK_HUB_URL: hubUrl, GK_MEMBERSHIP_SECRET: SECRET, ADMIN_KEY: 'twin-deck' };
  delete env.DATABASE_URL;
  Object.assign(env, extraEnv);
  const proc = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stderr.on('data', d => process.stderr.write('[arena] ' + d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base + '/login'); if (r.status === 200) { await r.text(); return { proc, base, dataDir }; } } catch { /* not up yet */ }
    await sleep(250);
  }
  proc.kill('SIGKILL');
  throw new Error('arena did not come up at ' + base);
}
const readWorld = (dataDir) => JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));

const mockA = await startMockHub(true);
const mockB = await startMockHub(false);
const HUB_A = process.env.HUB_URL || mockA.url;
const HUB_B = mockB.url;
console.log('mock hub (armed terms):', HUB_A, process.env.HUB_URL ? '(external HUB_URL in use)' : '');
console.log('mock hub (stage-2 terms):', HUB_B);

// ================= Stage 2 extension (arena B: pass never arms) =====
{
  const { proc, base } = await bootArena(HUB_B);
  try {
    const jar = new Jar();
    const post = await req(jar, base + '/auth/key', { method: 'POST', ...form({ key: MEMBER.key }) });
    check('stage2-1 key door lands the fighter', post.status === 303 && post.location === '/profile', `status ${post.status}`);
    const prof = await req(jar, base + '/profile', { doc: true });
    check('stage2-2 profile shows the hub standing', prof.status === 200 && prof.text.includes('Gatekeeper standing') && prof.text.includes('PAID'));
    const jar2 = new Jar();
    const sso = passFor('gk-sso.', { mid: MEMBER.id, email: MEMBER.email, rank: MEMBER.rank, mult: MEMBER.mult, badges: [], iat: Date.now() });
    await req(jar2, base + '/', { doc: true, headers: { 'x-gk-sso': sso } });
    const prof2 = await req(jar2, base + '/profile', { doc: true });
    check('stage2-3 gate pass lands the fighter', prof2.status === 200 && prof2.text.includes('Gatekeeper standing'));
    const jar3 = new Jar();
    const forged = passFor('gk-sso.', { mid: MEMBER.id, email: MEMBER.email, rank: MEMBER.rank, mult: MEMBER.mult, badges: [], iat: Date.now() }).slice(0, -2) + 'zz';
    await req(jar3, base + '/', { doc: true, headers: { 'x-gk-sso': forged } });
    const prof3 = await req(jar3, base + '/profile', { doc: true });
    check('stage2-4 forged pass lands nobody', prof3.status === 200 && !prof3.text.includes('Gatekeeper standing') && prof3.text.includes('Claim your profile'));
    const bad = await req(new Jar(), base + '/auth/key', { method: 'POST', ...form({ key: 'GK-WRONG-KEY' }) });
    check('stage2-5 unknown key refused (401)', bad.status === 401, `status ${bad.status}`);
  } finally { proc.kill('SIGKILL'); }
}

// ================= Device suite (arena A: armed) =====================
{
  const { proc, base, dataDir } = await bootArena(HUB_A, { GK_DEVICE_HALF_LIFE_MS: '1500' });
  try {
    // D1 — password relay
    const jar = new Jar();
    const post = await req(jar, base + '/auth/login', { method: 'POST', ...form({ email: MEMBER.email, password: MEMBER.password }) });
    check('device-1 password relay bounces through the hub landing', post.status === 302 && String(post.location || '').startsWith(HUB_A + '/__gk/sso/land?ticket='), `status ${post.status}`);
    const landed = await follow(jar, post, base + "/auth/login");
    check('device-2 relay landing signs the fighter in', landed.status === 200 && landed.text.includes('Gatekeeper standing') && landed.text.includes('PAID'), `status ${landed.status}`);
    await sleep(300);
    const world1 = readWorld(dataDir);
    const adaRecs = Object.values(world1.players).filter(p => p.email === MEMBER.email);
    const ada = adaRecs[0] || {};
    check('device-3 fighter record stamped (mid + deviceId + rank + multiplier carried)',
      adaRecs.length === 1 && ada.gkMemberId === MEMBER.id && ada.gkDeviceId === MEMBER.device && ada.gkRank === 'PAID' && ada.gkMultiplier === 10,
      JSON.stringify({ n: adaRecs.length, mid: ada.gkMemberId, dev: ada.gkDeviceId, rank: ada.gkRank, mult: ada.gkMultiplier }));
    // D2 — key relay lands the SAME fighter
    const jarK = new Jar();
    const postK = await req(jarK, base + '/auth/key', { method: 'POST', ...form({ key: MEMBER.key }) });
    const landedK = await follow(jarK, postK, base + "/auth/key");
    await sleep(300);
    const world2 = readWorld(dataDir);
    const adaRecs2 = Object.values(world2.players).filter(p => p.email === MEMBER.email);
    check('device-4 key relay lands the same fighter', postK.status === 302 && landedK.status === 200 && adaRecs2.length === 1 && adaRecs2[0].id === ada.id);
    // D3 — passkey/Google door
    const door = await req(new Jar(), base + '/auth/hub');
    check('device-5 passkey/Google is a door to the hub begin road',
      door.status === 302 && String(door.location || '') === HUB_A + '/__gk/sso/begin?house=twin&return=' + encodeURIComponent(base + '/profile'),
      String(door.location || ''));
    // D4 — direct-visit bounce lands a hub-signed-in visitor
    const jarB = new Jar();
    await req(jarB, HUB_A + '/__test__/signin');
    const bounce = await req(jarB, base + '/profile', { doc: true });
    check('device-6 direct visit bounces once to the hub check',
      bounce.status === 302 && String(bounce.location || '').startsWith(HUB_A + '/__gk/sso/check?house=twin&return='), `status ${bounce.status}`);
    const landedB = await follow(jarB, bounce, base + "/profile");
    check('device-7 bounce returns signed in (mint pass verified)', landedB.status === 200 && landedB.text.includes('Gatekeeper standing') && jarB.has('ta_sess'));
    const second = await req(jarB, base + '/profile', { doc: true });
    check('device-8 second visit does not bounce', second.status === 200 && !second.location);
    const jarC = new Jar();
    await req(jarC, HUB_A + '/__test__/signin');
    jarC.c.set('gk_checked', '1');
    const checkedVisit = await req(jarC, base + '/profile', { doc: true });
    check('device-9 gk_checked guard: no second bounce inside 15 min', checkedVisit.status === 200 && !checkedVisit.location);
    // D5 — guest path
    const jarG = new Jar();
    const gBounce = await req(jarG, base + '/profile', { doc: true });
    const gLand = await follow(jarG, gBounce, base + "/profile");
    check('device-10 guest path: bounce, guest marker, guest served', gBounce.status === 302 && gLand.status === 200 && gLand.text.includes('Claim your profile') && !jarG.has('ta_sess'));
    // D6 — forged / stale / replayed passes land nobody
    const forgedMint = passFor('gk-mint.', { mid: MEMBER.id, email: MEMBER.email, rank: 'PAID', mult: 10, badges: [], house: 'twin', device: MEMBER.device, iat: Date.now(), jti: 'forged1' }).slice(0, -2) + 'zz';
    const jarF = new Jar();
    await follow(jarF, await req(jarF, base + "/profile?gk_mint=" + encodeURIComponent(forgedMint), { doc: true }), base + "/profile");
    const profF = await req(jarF, base + '/profile', { doc: true });
    check('device-11 forged mint pass lands nobody', !jarF.has('ta_sess') && profF.status === 200 && !profF.text.includes('Gatekeeper standing'));
    const staleMint = (await (await fetch(HUB_A + '/__test__/mint?age=120000')).json()).mint;
    const jarS = new Jar();
    await follow(jarS, await req(jarS, base + "/profile?gk_mint=" + encodeURIComponent(staleMint), { doc: true }), base + "/profile");
    check('device-12 stale mint pass lands nobody', !jarS.has('ta_sess'));
    const freshMint = (await (await fetch(HUB_A + '/__test__/mint')).json()).mint;
    const jarR1 = new Jar();
    await follow(jarR1, await req(jarR1, base + "/profile?gk_mint=" + encodeURIComponent(freshMint), { doc: true }), base + "/profile");
    const jarR2 = new Jar();
    await follow(jarR2, await req(jarR2, base + "/profile?gk_mint=" + encodeURIComponent(freshMint), { doc: true }), base + "/profile");
    check('device-13 mint pass is single-use (replay lands nobody)', jarR1.has('ta_sess') && !jarR2.has('ta_sess'));
    // D7 — standing door
    const stand = await fetch(base + '/__gk/standing?member=' + MEMBER.id, { headers: { 'x-gk-house-secret': SECRET } });
    const standJson = await stand.json();
    const { sig, ...standRest } = standJson;
    check('device-14 standing door answers signed, with the profile\u2019s own standing words',
      stand.status === 200 && sig === sign(standRest) && standJson.house === 'twin' && standJson.member.linked === true
      && standJson.member.localName === (ada.displayName || null) && standJson.rankSeen === 'PAID' && standJson.multiplierApplied === 10
      && standJson.numbers.some(n => n.label === 'Fighter' && n.value === String(ada.displayName || 'A fighter'))
      && standJson.numbers.some(n => n.label === 'Gatekeeper standing' && n.value.includes('PAID')),
      `status ${stand.status} body ${JSON.stringify(standJson).slice(0, 200)}`);
    const noSecret = await fetch(base + '/__gk/standing?member=' + MEMBER.id);
    const wrongSecret = await fetch(base + '/__gk/standing?member=' + MEMBER.id, { headers: { 'x-gk-house-secret': 'nope' } });
    check('device-15 standing door is 401 without the secret', noSecret.status === 401 && wrongSecret.status === 401, `${noSecret.status}/${wrongSecret.status}`);
    // D8 — sign-out copy (jar from D1, device still alive at the hub)
    const profCopy = await req(jar, base + '/profile', { doc: true });
    check('device-16 sign-out copy: Arena-only here, device sign-out at the Gatekeeper profile',
      profCopy.status === 200 && profCopy.text.includes('ends the Arena only') && profCopy.text.includes('Gatekeeper profile'));
    // D9 — revoked device dies at the half-life re-check (run last on A)
    await fetch(HUB_A + '/__test__/revoke', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ device: MEMBER.device }) });
    await sleep(1800);
    const after = await req(jar, base + '/', { doc: true });
    const profAfter = await req(jar, base + '/profile', { doc: true });
    check('device-17 revoked device: session ends at the half-life re-check',
      after.status === 200 && !after.text.includes('Sign out') && profAfter.status === 200 && !profAfter.text.includes('Gatekeeper standing'));
  } finally { proc.kill('SIGKILL'); }
}

// ================= Not-armed purity (arena B again, fresh) ==========
{
  const { proc, base } = await bootArena(HUB_B);
  try {
    const jar = new Jar();
    const visit = await req(jar, base + '/profile', { doc: true });
    check('device-18 not armed: no bounce — pure Stage 2', visit.status === 200 && !visit.location && visit.text.includes('Claim your profile'));
    const su = await req(jar, base + '/auth/signup', { method: 'POST', ...form({ email: 'native@example.com', password: 'native-password-1', displayName: 'Native' }) });
    const prof = await req(jar, base + '/profile', { doc: true });
    check('device-19 not armed: native signup/login road untouched', su.status === 303 && prof.status === 200 && prof.text.includes('Native'));
  } finally { proc.kill('SIGKILL'); }
}

// ================= Hub-down = today's behavior (arena C) ============
{
  const { proc, base } = await bootArena('http://127.0.0.1:1');
  try {
    const jar = new Jar();
    const login = await req(jar, base + '/login', { doc: true });
    const visit = await req(jar, base + '/profile', { doc: true });
    check('device-20 hub down: no bounce, sign-in page serves as today', login.status === 200 && login.text.includes('Member Key') && visit.status === 200 && !visit.location);
    const su = await req(jar, base + '/auth/signup', { method: 'POST', ...form({ email: 'down@example.com', password: 'down-password-1', displayName: 'Down' }) });
    check('device-21 hub down: native signup still works (fail open)', su.status === 303, `status ${su.status}`);
  } finally { proc.kill('SIGKILL'); }
}

mockA.srv.close();
mockB.srv.close();
console.log(`\nDEVICE BOOT TEST: ${passed}/${passed + failed} passed`);
process.exit(failed ? 1 : 0);

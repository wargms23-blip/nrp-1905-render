const express = require('express'), path = require('path'), crypto = require('crypto'), bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken'), cookieParser = require('cookie-parser');
const geo = require('./lib/geo'), sim = require('./lib/sim'), world = require('./lib/world'), openStore = require('./lib/store');
const { clamp, num, rid, IDEO } = sim;
const SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET) console.warn('JWT_SECRET not set: everyone is logged out on each restart');

// ---------- schema: s text, n number, b yes/no, l comma list, kv "name:value, ..." pairs, ref = nation id ----------
const S = {
  nations: { name: 's', ruler: 's', capital: 's', government: 's', ideology: 's', color: 's', x: 'n', y: 'n', gdp: 'n', research: 'n', industry: 'n', infrastructure: 'n', land: 'n', pop: 'n', power: 'n',
    taxRate: 'n', treasury: 'n', morale: 'n', welfare: 'n', agri: 'n', survey: 'n', press: 'n', franchise: 'n', standing: 'n', spies: 'n', tech: 'l', resources: 'kv', military: 'kv', allies: 'kv', blurb: 's' },
  companies: { name: 's', nation: 'ref', kind: 's', industry: 's', value: 'n', employees: 'n', cartel: 'b', description: 's' },
  organisations: { name: 's', kind: 's', nation: 'ref', dues: 'n', description: 's' },
  parties: { name: 's', nation: 'ref', ideology: 's', leader: 's', seats: 'n', inGovernment: 'b', taxPref: 'n', demand: 's' },
  rebellions: { name: 's', nation: 'ref', ideology: 's', leader: 's', kind: 's', strength: 'n', status: 's' },
  wars: { name: 's', nation: 'ref', opponent: 'ref', cause: 's', status: 's', intensity: 'n', summary: 's' },
  treaties: { name: 's', kind: 's', nation: 'ref', partner: 'ref', status: 's', terms: 's' },
  units: { name: 's', kind: 's', nation: 'ref', x: 'n', y: 'n', strength: 'n', note: 's' }
};
// A nation's own player may change these straight away.  Everything else needs an admin to approve a request (or is run by the simulation / the shop).
const NATION_DIRECT = ['taxRate', 'blurb', 'ruler', 'capital', 'government'];
const SYSTEM_FIELDS = ['press', 'franchise', 'standing', 'spies', 'tech']; // run by the simulation and by actions
const REQ_FIELDS = Object.keys(S.nations).filter(k => !NATION_DIRECT.includes(k) && k !== 'name' && !SYSTEM_FIELDS.includes(k));
const id = () => crypto.randomBytes(4).toString('hex');
const cv = (t, v) => {
  if (t == 'n') return +v || 0;
  if (t == 'b') return v === true || v === 'true' || v === 'on';
  if (t == 'l') return (Array.isArray(v) ? v : String(v || '').split(',')).map(x => String(x).trim().slice(0, 100)).filter(Boolean).slice(0, 50);
  if (t == 'kv') { const o = {}; (v && typeof v == 'object' ? Object.entries(v) : String(v || '').split(',').map(p => p.split(':'))).slice(0, 60).forEach(([k, x]) => { k = String(k).trim().slice(0, 60); x = String(x ?? '').trim().slice(0, 100); if (k && k != '__proto__') o[k] = x !== '' && !isNaN(+x) ? +x : x }); return o }
  return String(v ?? '').slice(0, 500) };
const fix = (f, c = 'nations') => { // keep numbers in sane ranges (the nation stats only apply to nations; a company's `industry` is text)
  if ('taxRate' in f) f.taxRate = clamp(Math.round(f.taxRate * 10) / 10, 0, 100);
  if ('morale' in f) f.morale = clamp(f.morale, 0, 100);
  if (c == 'nations') for (const k of ['welfare', 'agri', 'survey', 'infrastructure', 'industry', 'research', 'press', 'franchise', 'standing']) if (k in f) f[k] = clamp(f[k], 0, 100);
  if (c == 'nations' && 'spies' in f) f.spies = clamp(Math.round(f.spies), 0, 12); if ('taxPref' in f) f.taxPref = clamp(f.taxPref, 0, 100); if ('dues' in f) f.dues = clamp(f.dues, 0, 50); if ('value' in f) f.value = Math.max(0, f.value);
  if ('intensity' in f) f.intensity = clamp(f.intensity, 1, 10);
  return f };

function seed() {
  const R = { Coal: 8400, Iron: 5200, Steel: 2100, Oil: 600, Grain: 9800, Timber: 4300, Gold: 12500, Saltpetre: 900, Rubber: 350 }, M = { 'Line infantry divisions': 42, 'Field artillery batteries': 120, Battleships: 6, Cruisers: 19, Destroyers: 24, Submarines: 3 };
  const k = ['name', 'ruler', 'capital', 'government', 'ideology', 'color', 'x', 'y', 'gdp', 'research', 'industry', 'land', 'pop', 'power'];
  const rows = [['Aldermere', 'King Aldric IV', 'Port Halvard', 'Constitutional Monarchy', 'Constitutional Monarchism', '#7a1f1a', 22, 30, 38, 38, 30, 412, 14.2, 34],
    ['Varnholt Empire', 'Kaiser Wendel II', 'Varnburg', 'Federal Empire', 'Imperialism', '#1f3a6e', 36, 55, 52, 45, 45, 690, 31.5, 60],
    ['Republic of Lysse', 'President Marcel Duvoir', 'Lysse', 'Republic', 'Liberal Republicanism', '#2f6b3a', 62, 50, 44, 38, 38, 520, 26, 40],
    ['Kingdom of Moravia', 'King Ottokar II', 'Moravar', 'Kingdom', 'Agrarianism', '#6b3a7a', 70, 76, 29, 35, 20, 300, 11.4, 35],
    ['Sultanate of Qasra', 'Sultan Idris VI', 'Qasrah', 'Sultanate', 'Absolute Monarchism', '#b5651d', 84, 60, 18, 25, 14, 610, 17, 25],
    ['Duchy of Torvane', 'Duke Hendrik III', 'Torvane', 'Duchy', 'Nationalism', '#2a7a7a', 68, 10, 22, 18, 9, 95, 3.1, 18],
    ['Cordovan Union', 'Chairman Elio Marsal', 'Cordova', 'Federal Union', 'Socialism', '#444444', 16, 64, 35, 30, 27, 260, 12.8, 30],
    ['Eastern Tsardom', 'Tsar Mikhail IX', 'Novgrad', 'Autocracy', 'Absolute Monarchism', '#5a4a2a', 83, 35, 47, 33, 33, 950, 48, 58]];
  const nations = rows.map(r => ({ id: id(), ...Object.fromEntries(k.map((x, i) => [x, r[i]])), tech: [], resources: { ...R }, military: { ...M }, allies: {}, blurb: '' }));
  const un = process.env.OWNER_USER || 'owner', pw = process.env.OWNER_PASS || crypto.randomBytes(6).toString('hex');
  if (!process.env.OWNER_PASS) console.log('Owner login created -> ' + un + ' / ' + pw);
  return { ver: 3, users: [{ id: id(), username: un, hash: bcrypt.hashSync(pw, 10), role: 'owner' }], nations, companies: [], organisations: [], parties: [], rebellions: [], wars: [], treaties: [], units: [], log: [], news: [], messages: [], requests: [], history: {}, sim: {},
    deposits: geo.generate(1905), settings: { startReal: Date.now(), startGame: Date.UTC(1905, 0, 1), daysPerYear: 3, revolutionHours: 48 } };
}
// Bring a database saved by an older version up to date (adds new collections and fields, keeps everything players did).
function migrate() {
  for (const c of ['companies', 'organisations', 'parties', 'rebellions', 'wars', 'treaties', 'units', 'news', 'messages', 'requests', 'log']) db[c] = db[c] || [];
  db.history = db.history || {}; db.sim = db.sim || {};
  db.settings = db.settings || { startReal: Date.now(), startGame: Date.UTC(1905, 0, 1), daysPerYear: 3 };
  if (!isFinite(+db.settings.revolutionHours)) db.settings.revolutionHours = 48;
  if ((db.ver || 1) < 2) { // the world now has a real terrain map: move the two seeded capitals that sat in the wrong place
    const MOVE = { 'Aldermere': [[31, 29], [22, 30]], 'Sultanate of Qasra': [[50, 92], [84, 60]] };
    for (const n of db.nations) { const m = MOVE[n.name]; if (m && +n.x == m[0][0] && +n.y == m[0][1]) { n.x = m[1][0]; n.y = m[1][1] } }
    db.ver = 2 }
  if (!Array.isArray(db.deposits)) db.deposits = geo.generate(1905);
  db.nations.forEach(sim.ensure); world.ensureW(db); db.ver = 3;
  if (!isFinite(+db.sim.last)) db.sim.last = sim.monthOf(db.settings);
}

let db, store, q0 = Promise.resolve(), bad = false;
const save = () => { const s = JSON.stringify(db); q0 = q0.then(() => store.save(s)).then(() => { bad = false }, e => { bad = true; console.error('save failed', e.message) }) };
// A nation with a hand-drawn border gets its land stat from the drawn area (cells x 750 km2), so the number always matches the map.
const AN = () => { let A = geo.analyse(db.nations, db.colonies), ch = false;
  for (const n of db.nations) if (geo.hasBorder(n) && A.stats[n.id]) { const L = Math.round(A.stats[n.id].cells * geo.KKM2_PER_CELL * 100) / 100; if (Math.abs(L - num(n.land)) > .001) { n.land = L; ch = true } }
  return ch ? geo.analyse(db.nations, db.colonies) : A };
const advanceNow = () => { try { if (sim.advance(db, AN())) save() } catch (e) { console.error('advance failed', e.stack) } };

const app = express(); app.set('trust proxy', 1); app.use(express.json({ limit: '100kb' }), cookieParser());
app.use((q, r, n) => { if (q.method != 'GET') { const j = r.json.bind(r); r.json = b => { q0.then(() => bad ? r.status(500).type('json').send('{"error":"Database save failed, please try again"}') : j(b)); return r } } n() });
app.use((q, r, n) => { try { q.u = db.users.find(u => u.id == jwt.verify(q.cookies.t, SECRET).id) } catch (e) { } n() });
app.use('/api', (q, r, n) => { advanceNow(); n() });
const pub = u => ({ id: u.id, username: u.username, role: u.role, nation: u.nation || null }), adm = u => u && (u.role == 'owner' || u.role == 'admin');
const need = (q, r, n) => q.u ? n() : r.status(401).json({ error: 'Login required' });
const admin = (q, r, n) => adm(q.u) ? n() : r.status(403).json({ error: 'Admins only' });
const note = (q, m) => { db.log.push({ t: Date.now(), by: q.u.username, m }); db.log = db.log.slice(-500) };
const no = (r, m) => r.status(403).json({ error: m || 'Not allowed' });
const bad400 = (r, m) => r.status(400).json({ error: m });
const nat = i => db.nations.find(n => n.id == i);
const tries = {};
app.post('/api/login', (q, r) => { const t = tries[q.ip] || (tries[q.ip] = { n: 0, t: Date.now() }); if (Date.now() - t.t > 9e5) { t.n = 0; t.t = Date.now() }
  if (t.n >= 10) return r.status(429).json({ error: 'Too many attempts. Wait 15 minutes.' });
  const u = db.users.find(x => x.username.toLowerCase() == String(q.body.username || '').toLowerCase());
  if (!u || !bcrypt.compareSync(String(q.body.password || ''), u.hash)) { t.n++; return r.status(401).json({ error: 'Wrong username or password' }) }
  r.cookie('t', jwt.sign({ id: u.id }, SECRET, { expiresIn: '7d' }), { httpOnly: true, sameSite: 'lax', secure: q.secure, maxAge: 6048e5 }); r.json(pub(u)) });
app.post('/api/logout', (q, r) => { r.clearCookie('t'); r.json({}) });

// ---------- public state ----------
function view(n, ctx, A) { const c = sim.compact(sim.calc(n, ctx)); return { ...n, sim: { w: world.summary(db, n, ctx, A), prestige: n.sim.prestige || 0, state: n.sim.state || 'ok', since: n.sim.since || null, mods: (n.sim.mods || []).map(m => ({ ev: m.ev, left: m.left })), c: { ...c, state: n.sim.state || 'ok' } } } }
app.get('/api/state', (q, r) => {
  const A = AN(), ctx = sim.makeCtx(db, A), o = {
    schema: S, nationEdit: NATION_DIRECT, requestable: REQ_FIELDS, me: q.u ? pub(q.u) : null, clock: { ...db.settings, now: Date.now() }, ideo: IDEO, morale: sim.MORALE,
    shop: sim.SHOP.map(s => ({ id: s.id, cat: s.cat, name: s.name, cost: s.cost, scale: s.scale || 0, stat: s.stat || null, max: s.max || null, tech: s.tech || null, disc: s.disc || null })),
    terrain: Object.fromEntries(Object.entries(geo.TER).map(([k, t]) => [k, { name: t.name, col: t.col, fert: t.fert, cold: t.cold, heat: t.heat, dis: t.dis }])),
    map: { w: geo.W, h: geo.H, cell: geo.CELL }, territory: geo.territory(A), geo: A.stats, news: db.news.slice(-120).reverse() };
  o.nations = db.nations.map(n => view(n, ctx, A)); for (const c in S) if (c != 'nations') o[c] = db[c];
  o.loans = db.loans; o.votes = db.votes; o.sanctions = db.sanctions; o.blockades = db.blockades; o.colonies = db.colonies; o.relations = db.relations; o.winner = db.winner || null; o.month = sim.monthOf(db.settings);
  o.decisions = db.decisions.filter(d => d.status === 'open' ? (adm(q.u) || q.u && d.nation === q.u.nation) : (adm(q.u) || q.u && d.nation === q.u.nation)).slice(-60);
  o.intel = q.u ? db.intel.filter(x => adm(q.u) || x.by === q.u.nation) : [];
  o.world = { kinds: Object.fromEntries(Object.entries(world.CK).map(([k, v]) => [k, v.n])), tech: world.TECH, votes: world.VOTE_TYPES, otext: world.OTEXT, okinds: Object.keys(world.OKINDS) };
  o.orgKind = Object.fromEntries(db.organisations.map(x => [x.id, world.okind(x)]));
  if (adm(q.u)) { o.users = db.users.map(pub); o.log = db.log.slice(-100).reverse(); o.requests = db.requests.slice(-200).reverse() }
  else if (q.u) o.requests = db.requests.filter(x => x.nation == q.u.nation).slice(-50).reverse();
  r.json(o) });
app.get('/api/history', (q, r) => r.json(db.history));
const ctxOf = () => sim.makeCtx(db, AN());
app.get('/api/forecast', (q, r) => { const n = nat(q.query.nation); if (!n) return r.status(404).json({ error: 'No such nation' }); const c = ctxOf(); r.json({ now: sim.compact(sim.calc(n, c)), at: sim.compact(sim.calc(n, c, q.query.tax)), curve: sim.curve(n, c) }) });

// ---------- accounts ----------
const mk = (b, role, nation) => { if (!/^[\w.-]{3,30}$/.test(b.username || '') || String(b.password || '').length < 8) return 'Username 3-30 chars (letters, numbers . _ -) and password 8+ chars';
  if (db.users.some(u => u.username.toLowerCase() == b.username.toLowerCase())) return 'Username taken';
  const u = { id: id(), username: b.username, hash: bcrypt.hashSync(b.password, 10), role }; if (nation) u.nation = nation; db.users.push(u); return u };
const canUser = (q, t) => t && (q.u.id == t.id || q.u.role == 'owner' && t.role != 'owner' || q.u.role == 'admin' && t.role == 'nation');
app.post('/api/users', need, (q, r) => { const role = q.body.role || 'nation';
  if (!(q.u.role == 'owner' && role == 'admin' || adm(q.u) && role == 'nation')) return no(r);
  if (role == 'nation' && !nat(q.body.nation)) return bad400(r, 'Pick a nation');
  if (role == 'admin' && q.body.nation && !nat(q.body.nation)) return bad400(r, 'Unknown nation');
  const u = mk(q.body, role, role == 'nation' ? q.body.nation : (q.body.nation || null)); if (typeof u == 'string') return bad400(r, u);
  note(q, 'created ' + role + ' account ' + u.username); save(); r.json(pub(u)) });
app.patch('/api/users/:i', need, (q, r) => { const t = db.users.find(u => u.id == q.params.i);
  if (q.body.nation !== undefined) { // an admin who also plays a nation cannot see that nation in the secret resource map
    if (q.u.role != 'owner' || !t || t.role == 'nation') return no(r, 'Only the owner can attach an admin account to a nation'); if (q.body.nation && !nat(q.body.nation)) return bad400(r, 'Unknown nation');
    if (q.body.nation) t.nation = q.body.nation; else delete t.nation; note(q, 'set nation of ' + t.username); if (!q.body.password) { save(); return r.json({}) } }
  if (!canUser(q, t) || String(q.body.password || '').length < 8) return no(r, 'Not allowed, or password under 8 characters');
  t.hash = bcrypt.hashSync(q.body.password, 10); note(q, 'changed password of ' + t.username); save(); r.json({}) });
app.delete('/api/users/:i', need, (q, r) => { const t = db.users.find(u => u.id == q.params.i);
  if (!canUser(q, t) || t.id == q.u.id || t.role == 'owner') return no(r);
  db.users = db.users.filter(u => u != t); note(q, 'deleted account ' + t.username); save(); r.json({}) });

// ---------- clock ----------
app.patch('/api/settings', need, (q, r) => { if (q.u.role != 'owner') return no(r, 'Only the owner can change the clock');
  const d = +q.body.daysPerYear, now = Date.now(); if (!(d >= 2 && d <= 5)) return bad400(r, 'Days per year must be between 2 and 5');
  const hrs = q.body.revolutionHours === undefined || q.body.revolutionHours === '' ? db.settings.revolutionHours : +q.body.revolutionHours; if (!(hrs >= 6 && hrs <= 240)) return bad400(r, 'Revolution deadline must be 6 to 240 hours');
  let g = sim.gd(db.settings, now);
  if (q.body.date) { if (!/^\d{4}-\d\d-\d\d$/.test(q.body.date) || isNaN(Date.parse(q.body.date))) return bad400(r, 'Bad date'); g = Date.parse(q.body.date) }
  db.settings = { ...db.settings, startReal: now, startGame: g, daysPerYear: d, revolutionHours: hrs }; db.sim.last = sim.monthOf(db.settings, now);
  note(q, 'set clock: 1 year = ' + d + ' real days, revolution deadline ' + hrs + 'h' + (q.body.date ? ', date ' + q.body.date : '')); save(); r.json(db.settings) });

// ---------- shop ----------
app.post('/api/buy', need, (q, r) => { const n = nat(q.body.nation); if (!n) return bad400(r, 'Pick a nation');
  if (!(adm(q.u) || q.u.nation == n.id)) return no(r);
  const res = sim.buy(n, String(q.body.item), q.body.qty, ctxOf().w[n.id]); if (res.error) return bad400(r, res.error);
  note(q, `bought ${res.done} x ${res.item} for ${n.name} (${res.spent})`); save(); r.json(res) });

// ---------- change requests (a player asks, an admin decides) ----------
app.post('/api/requests', need, (q, r) => { if (q.u.role != 'nation') return no(r, 'Admins can edit directly'); const n = nat(q.u.nation); if (!n) return no(r);
  const ch = {}; for (const k of Object.keys(q.body.changes || {})) { if (!REQ_FIELDS.includes(k)) return bad400(r, 'Cannot request a change to ' + k); ch[k] = cv(S.nations[k], q.body.changes[k]) }
  const note_ = String(q.body.note || '').slice(0, 500); if (!Object.keys(ch).length && !note_) return bad400(r, 'Nothing requested');
  if (db.requests.filter(x => x.nation == n.id && x.status == 'pending').length >= 8) return bad400(r, 'Too many pending requests');
  const rec = { id: id(), nation: n.id, by: q.u.username, t: Date.now(), changes: ch, note: note_, status: 'pending' }; db.requests.push(rec); db.requests = db.requests.slice(-400);
  note(q, 'requested a change for ' + n.name); save(); r.json(rec) });
app.patch('/api/requests/:i', need, admin, (q, r) => { const x = db.requests.find(y => y.id == q.params.i); if (!x || x.status != 'pending') return r.status(404).json({ error: 'No such pending request' });
  const st = q.body.status; if (!['approved', 'rejected'].includes(st)) return bad400(r, 'approved or rejected');
  if (st == 'approved') { const n = nat(x.nation); if (!n) return bad400(r, 'Nation no longer exists'); const f = fix({ ...x.changes }); Object.assign(n, f); sim.ensure(n) }
  x.status = st; x.by2 = q.u.username; x.t2 = Date.now(); x.reason = String(q.body.reason || '').slice(0, 300);
  note(q, st + ' request ' + x.id + ' of ' + (nat(x.nation) || { name: '?' }).name); save(); r.json(x) });
app.delete('/api/requests/:i', need, (q, r) => { const x = db.requests.find(y => y.id == q.params.i); if (!x) return r.status(404).json({ error: 'Not found' });
  if (!(adm(q.u) || x.nation == q.u.nation && x.status == 'pending')) return no(r); db.requests = db.requests.filter(y => y != x); save(); r.json({}) });

// ---------- news and messages ----------
app.post('/api/news', need, admin, (q, r) => { const t = String(q.body.text || '').trim().slice(0, 400); if (!t) return bad400(r, 'Write something'); sim.addNews(db, 'announcement', t, q.body.nation && nat(q.body.nation) ? q.body.nation : null); note(q, 'posted news'); save(); r.json({}) });
app.delete('/api/news/:i', need, admin, (q, r) => { db.news = db.news.filter(x => x.id != q.params.i); save(); r.json({}) });
const sent = {};
app.get('/api/messages', need, (q, r) => r.json(adm(q.u) ? db.messages.slice(-300).reverse() : db.messages.filter(m => m.from == q.u.nation || m.to == q.u.nation).slice(-200).reverse()));
app.post('/api/messages', need, (q, r) => { const from = adm(q.u) ? q.body.from : q.u.nation; if (!nat(from) || !nat(q.body.to)) return bad400(r, 'Pick sender and recipient'); if (from == q.body.to) return bad400(r, 'Pick another nation');
  const text = String(q.body.text || '').trim().slice(0, 1000); if (!text) return bad400(r, 'Write a message');
  const s = (sent[q.u.id] = (sent[q.u.id] || []).filter(t => Date.now() - t < 6e5)); if (s.length >= 20) return r.status(429).json({ error: 'Slow down: 20 messages per 10 minutes' }); s.push(Date.now());
  const m = { id: id(), t: Date.now(), g: sim.gd(db.settings), from, to: q.body.to, by: q.u.username, text }; db.messages.push(m); db.messages = db.messages.slice(-1000); save(); r.json(m) });
app.delete('/api/messages/:i', need, admin, (q, r) => { db.messages = db.messages.filter(m => m.id != q.params.i); save(); r.json({}) });

// ---------- the secret resource map (admins and owner only; a viewer's own nation, land and waters, is left out) ----------
function viewerMask(u) { const A = AN(); return { A, hi: u.nation && A.idx[u.nation] != null ? A.idx[u.nation] : -2 } }
const dview = (A, d) => { const i = A.own[d.c]; return { id: d.id, t: d.t, c: d.c, r: d.r, sea: geo.isWater(d.c), owner: i >= 0 ? A.list[i].id : null, zone: i >= 0 ? A.zone[d.c] : 0 } };
app.get('/api/resources', need, admin, (q, r) => { const { A, hi } = viewerMask(q.u), deps = db.deposits.filter(d => A.own[d.c] !== hi).map(d => dview(A, d)), summary = {};
  for (const d of deps) { const k = d.owner || 'none'; (summary[k] = summary[k] || {})[d.t] = (summary[k][d.t] || 0) + 1 }
  r.json({ map: { w: geo.W, h: geo.H, cell: geo.CELL }, types: Object.fromEntries(geo.RESKEYS.map(k => [k, { name: geo.RES[k].n, col: geo.RES[k].col, min: geo.RES[k].min, land: Object.keys(geo.RES[k].land).length > 0, sea: !!geo.RES[k].sea }])),
    deposits: deps, territory: geo.territory(A, hi >= 0 ? A.list[hi].id : null), summary, hiddenNation: hi >= 0 ? A.list[hi].name : null }) });
const place = (q, r) => { const { A, hi } = viewerMask(q.u), b = q.body, t = geo.RES[b.t]; if (!t) { bad400(r, 'Unknown resource'); return null }
  const c = b.c != null ? Math.floor(+b.c) : geo.cellOfPct(+b.x, +b.y); if (!(c >= 0 && c < geo.N)) { bad400(r, 'Off the map'); return null }
  if (A.own[c] === hi) { no(r, 'You cannot place resources inside your own nation'); return null }
  if (geo.grid[c] == 108) { bad400(r, 'Lakes hold no deposits'); return null }
  if (geo.isWater(c) ? !t.sea : !Object.keys(t.land).length) { bad400(r, t.n + ' cannot be found ' + (geo.isWater(c) ? 'at sea' : 'on land')); return null }
  return { c, A } };
app.post('/api/resources/regenerate', need, (q, r) => { if (q.u.role != 'owner') return no(r, 'Only the owner can regenerate the map'); const seed = Math.floor(num(q.body.seed, Date.now() % 1e6)); db.deposits = geo.generate(seed); note(q, 'regenerated the resource map'); save(); r.json({ count: db.deposits.length }) });
app.post('/api/resources', need, admin, (q, r) => { const p = place(q, r); if (!p) return; const d = { id: 'd' + id(), t: q.body.t, c: p.c, r: clamp(Math.round(num(q.body.r, 50)), 1, 100) }; db.deposits.push(d); note(q, 'added a ' + geo.RES[d.t].n + ' deposit'); save(); r.json(dview(p.A, d)) });
const mine = (q, r) => { const { A, hi } = viewerMask(q.u), d = db.deposits.find(x => x.id == q.params.i); if (!d || A.own[d.c] === hi) { r.status(404).json({ error: 'No such deposit' }); return null } return d };
app.patch('/api/resources/:i', need, admin, (q, r) => { const d = mine(q, r); if (!d) return; d.r = clamp(Math.round(num(q.body.r, d.r)), 1, 100); save(); r.json({}) });
app.delete('/api/resources/:i', need, admin, (q, r) => { const d = mine(q, r); if (!d) return; db.deposits = db.deposits.filter(x => x != d); note(q, 'removed a ' + geo.RES[d.t].n + ' deposit'); save(); r.json({}) });

// ---------- hand-drawn borders (admins draw a line on the map; the server converts the enclosed land to km2) ----------
const polyIn = b => { const pts = geo.cleanBorder(b && b.points); return pts.length >= 3 ? pts : null };
app.post('/api/border/preview', need, (q, r) => { if (!adm(q.u)) return no(r, 'Admins only'); const pts = polyIn(q.body); if (!pts) return r.json({ cells: 0, km2: 0, overlap: [] });
  const cells = geo.polyCells(pts), mine = new Set(cells), overlap = [];
  for (const n of db.nations) if (n.id != q.body.nation && geo.hasBorder(n)) { let k = 0; for (const c of geo.polyCells(n.border)) if (mine.has(c)) k++; if (k) overlap.push({ nation: n.id, name: n.name, km2: Math.round(k * geo.KKM2_PER_CELL * 1000) }) }
  r.json({ cells: cells.length, km2: Math.round(cells.length * geo.KKM2_PER_CELL * 1000), overlap }) });
app.put('/api/nations/:id/border', need, (q, r) => { if (!adm(q.u)) return no(r, 'Admins only'); const n = nat(q.params.id); if (!n) return r.status(404).json({ error: 'No such nation' }); const pts = polyIn(q.body);
  if (!pts) return bad400(r, 'Draw a closed shape with at least 3 points'); if (geo.polyCells(pts).length < 4) return bad400(r, 'That shape holds too little land (under 3000 km2)');
  n.border = pts.map(p => [+p[0].toFixed(2), +p[1].toFixed(2)]); const A = AN(); note(q, `drew border of ${n.name}`); save(); r.json({ ok: true, land: n.land, km2: Math.round(n.land * 1000), cells: (A.stats[n.id] || {}).cells }) });
app.delete('/api/nations/:id/border', need, (q, r) => { if (!adm(q.u)) return no(r, 'Admins only'); const n = nat(q.params.id); if (!n) return r.status(404).json({ error: 'No such nation' }); delete n.border; AN(); note(q, `cleared drawn border of ${n.name}`); save(); r.json({ ok: true }) });

// ---------- world actions (companies, loans, votes, rebels, spies, colonies, blockades, decisions, tech ...) ----------
const FROM = { coFund: 'companies:company', coCartel: 'companies:company', coLevy: 'companies:company', coPatron: 'companies:company', coNationalise: 'companies:company', repay: 'loans:loan', orgKick: 'organisations:org', orgDues: 'organisations:org', concede: 'rebellions:rebellion', offensive: 'rebellions:rebellion', liftBlockade: 'blockades:id', decide: 'decisions:decision', partyFund: 'parties:party' };
app.post('/api/w/:act', need, (q, r) => { const fn = world.ACT[q.params.act]; if (!fn || !Object.prototype.hasOwnProperty.call(world.ACT, q.params.act)) return r.status(404).json({ error: 'Unknown action' });
  const a = adm(q.u), b = q.body || {}; let nid = a ? b.nation : q.u.nation;
  if (a && !nid && FROM[q.params.act]) { const [col, key] = FROM[q.params.act].split(':'), rec = db[col].find(x => x.id == b[key]); nid = rec && (rec.nation || rec.by); }
  const n = nat(nid); if (!n) return bad400(r, a ? 'Say which nation is acting' : 'Your account has no nation');
  const A = AN(), c = { db, A, n, b, adm: a, g: sim.gd(db.settings), month: sim.monthOf(db.settings), rnd: Math.random }; let res;
  try { res = fn(c) } catch (e) { console.error('action', q.params.act, e.stack); return r.status(500).json({ error: 'Action failed' }) }
  if (res && res.error) return bad400(r, res.error); sim.ensure(n); note(q, `${q.params.act} for ${n.name}`); save(); r.json(res || {}) });

// ---------- generic collections (nations, companies, wars, treaties, units ...) ----------
const col = (q, r, n) => S[q.params.c] ? n() : r.status(404).json({ error: 'Unknown collection' });
const pick = (c, b, allowed) => { const o = {}; for (const k of allowed) if (k in b) o[k] = cv(S[c][k], b[k]); return fix(o, c) };
const OWN_EDIT = { companies: ['name', 'industry', 'description'], organisations: ['name', 'kind', 'description'], parties: ['name', 'ideology', 'leader', 'taxPref', 'demand'], rebellions: [] };
const mayEdit = (q, c, rec) => adm(q.u) ? Object.keys(S[c]) : c == 'nations' ? (rec.id == q.u.nation ? NATION_DIRECT : []) : (rec.nation == q.u.nation ? (OWN_EDIT[c] || Object.keys(S[c]).filter(k => k != 'nation')) : []);
const badRef = (c, f) => { for (const k in S[c]) if (S[c][k] == 'ref' && k in f && !nat(f[k])) return k; return null };
app.post('/api/:c', need, col, (q, r) => { const c = q.params.c, a = adm(q.u);
  if (c == 'nations' && !a) return no(r, 'Only admins can add nations'); if (!a && q.u.role != 'nation') return no(r);
  const f = pick(c, q.body, Object.keys(S[c])); for (const k in S[c]) if (!(k in f)) f[k] = cv(S[c][k], '');
  if (!a) f.nation = q.u.nation; if (!f.name) return bad400(r, 'Name required'); if (!a && c == 'rebellions') return no(r, 'Rebellions arise on their own, or by spies and funding');
  if (!a && c == 'companies') { f.value = 5; f.employees = 1; f.cartel = false; f.kind = f.kind in world.CK ? f.kind : world.kindOfText(f.industry) } if (!a && c == 'parties') { f.seats = 5; f.inGovernment = false } if (!a && c == 'organisations') f.dues = 0;
  if (c != 'nations') { const k = badRef(c, f); if (k) return bad400(r, 'Pick a nation for ' + k) }
  if (c == 'wars' && f.nation == f.opponent) return bad400(r, 'A nation cannot fight itself'); if (c == 'treaties' && f.nation == f.partner) return bad400(r, 'Pick another partner');
  if (c == 'nations') { if (!f.x && !f.y) { f.x = 50; f.y = 50 } if (!f.land) f.land = 100; if (!f.taxRate) f.taxRate = 30 }
  const rec = { id: id(), ...f }; if (c == 'organisations') { rec.members = [rec.nation]; rec.funds = 0; rec.cap = 0; rec.arrears = {} } if (c == 'companies') { rec.stakes = {}; if (!(rec.kind in world.CK)) rec.kind = world.kindOfText(rec.industry) } if (c == 'parties') { rec.funds = 0; rec.coalition = false } if (c == 'rebellions') { rec.funds = 0; rec.sponsor = '' }
  if (c == 'nations') { sim.ensure(rec); if (q.body.username) { const u = mk(q.body, 'nation', rec.id); if (typeof u == 'string') return bad400(r, u) } }
  db[c].push(rec); note(q, 'created ' + c + ' ' + rec.name);
  if (c == 'wars') sim.addNews(db, 'war', `${(nat(rec.nation) || {}).name} and ${(nat(rec.opponent) || {}).name} are at war: ${rec.name}.`, rec.nation);
  if (c == 'treaties') sim.addNews(db, 'treaty', `${(nat(rec.nation) || {}).name} and ${(nat(rec.partner) || {}).name} sign a ${rec.kind || 'treaty'}: ${rec.name}.`, rec.nation);
  save(); r.json(rec) });
app.patch('/api/:c/:i', need, col, (q, r) => { const c = q.params.c, rec = db[c].find(x => x.id == q.params.i); if (!rec) return r.status(404).json({ error: 'Not found' });
  const al = mayEdit(q, c, rec); if (!al.length) return no(r); const f = pick(c, q.body, al); const k = c == 'nations' ? null : badRef(c, f); if (k) return bad400(r, 'Pick a nation for ' + k);
  const was = rec.status; Object.assign(rec, f); if (c == 'nations') sim.ensure(rec);
  if ((c == 'wars' || c == 'treaties') && f.status && f.status != was) sim.addNews(db, c == 'wars' ? 'war' : 'treaty', `${rec.name}: now ${f.status}.`, rec.nation);
  note(q, 'edited ' + c + ' ' + rec.name + ' (' + Object.keys(f).join(', ') + ')'); save(); r.json(rec) });
app.delete('/api/:c/:i', need, col, (q, r) => { const c = q.params.c, rec = db[c].find(x => x.id == q.params.i); if (!rec) return r.status(404).json({ error: 'Not found' });
  if (!(adm(q.u) || c != 'nations' && rec.nation == q.u.nation)) return no(r);
  db[c] = db[c].filter(x => x != rec);
  if (c == 'nations') { db.users = db.users.filter(u => u.nation != rec.id || u.role != 'nation'); db.users.forEach(u => { if (u.nation == rec.id) delete u.nation });
    for (const k in S) if (k != 'nations') db[k] = db[k].filter(x => x.nation != rec.id && x.opponent != rec.id && x.partner != rec.id);
    db.loans = db.loans.filter(l => l.nation != rec.id); db.colonies = db.colonies.filter(x => x.nation != rec.id); db.blockades = db.blockades.filter(b => b.by != rec.id && b.target != rec.id); db.sanctions = db.sanctions.filter(x => x.target != rec.id); db.decisions = db.decisions.filter(x => x.nation != rec.id); db.intel = db.intel.filter(x => x.by != rec.id && x.target != rec.id);
    for (const o of db.organisations) o.members = o.members.filter(m => m != rec.id); for (const x of db.companies) delete x.stakes[rec.id]; for (const k in db.relations) if (k.split('|').includes(rec.id)) delete db.relations[k]; db.votes = db.votes.filter(v => v.target != rec.id && v.other != rec.id);
    delete db.history[rec.id]; db.requests = db.requests.filter(x => x.nation != rec.id); db.messages = db.messages.filter(m => m.from != rec.id && m.to != rec.id) }
  note(q, 'deleted ' + c + ' ' + rec.name); save(); r.json({}) });
app.use(express.static(path.join(__dirname, 'public')));
module.exports = { app, S };

if (require.main === module) (async () => {
  store = await openStore(); db = await store.load(); if (!db) db = seed(); migrate(); advanceNow(); save();
  setInterval(advanceNow, 6e4).unref();
  app.listen(process.env.PORT || 3000, () => console.log('Listening')) })().catch(e => { console.error(e); process.exit(1) });

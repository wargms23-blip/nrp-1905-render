// World systems on top of the economy: companies, banks, shares, organisations and votes, parties and elections, rebellions,
// spies, colonies, blockades, decision events, technology, prestige.  `build` turns the database into per-nation modifiers that
// sim.calc reads (so the forecast sees them); `post` runs the monthly side effects; ACT holds every player action.
const sim = require('./sim'), geo = require('./geo');
const { clamp, num, r1, r2, rid, addNews, IDEO } = sim;
const r3 = v => Math.round(v * 1000) / 1000;
const mulberry = s => () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 };
const hash = s => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0 };
const pickOne = (a, rnd) => a[Math.floor(rnd() * a.length)];

// ---------------- tables ----------------
const CK = { general: { n: 'General industry', k: 1 }, bank: { n: 'Bank', k: .8 }, shipyard: { n: 'Shipyard', k: 1 }, arms: { n: 'Arms maker', k: 1.1 }, railway: { n: 'Railway company', k: .9 }, mining: { n: 'Mining concession', k: 1.15 }, trade: { n: 'Trading house', k: 1 } };
const kindOfText = t => { t = String(t || ''); return /bank|financ|credit/i.test(t) ? 'bank' : /ship|dock/i.test(t) ? 'shipyard' : /arms|gun|munition|weapon|armament/i.test(t) ? 'arms' : /rail/i.test(t) ? 'railway' : /min(e|ing)|coal|ore|quarr/i.test(t) ? 'mining' : /trad|merchant|shipping|import/i.test(t) ? 'trade' : 'general' };
const OKINDS = { trade: /trade/i, science: /scien|research|academ/i, arbitration: /arbitr|court/i, relief: /relief|famine|red cross/i, shipping: /shipping|maritime|ocean/i, arms: /arms|disarm|naval|conference/i };
const okind = o => { for (const k in OKINDS) if (OKINDS[k].test(o.kind || '') || OKINDS[k].test(o.name || '') && k !== 'arms') return k; return 'other' };
const OTEXT = { trade: 'Members enjoy cheaper trade: more trade income.', science: 'Members share discoveries: faster research.', arbitration: 'Members can submit border disputes to a ruling vote.', relief: 'Dues buy grain for members in famine; famine deaths are halved.', shipping: 'Members cannot be blockaded by each other and set maritime rights.', arms: 'Members may vote a cap on battleships; cheaters lose standing.', other: 'A general club of nations: vote on sanctions and expel members.' };
const VOTE_TYPES = { sanction: 'Embargo a nation', lift: 'Lift an embargo', armscap: 'Cap battleships', arbitrate: 'Arbitrate a border dispute', expel: 'Expel a member' };
const TECH = [
  { id: 'medicine', name: 'Germ theory and sanitation', res: 15, cost: 140, txt: 'Disease deaths fall by 35%.' },
  { id: 'radio', name: 'Wireless telegraphy', res: 20, cost: 160, txt: '+2 morale from a connected nation; lets you run 2 more spies.' },
  { id: 'steelmill', name: 'Open-hearth steelworks', res: 22, cost: 200, txt: 'Steel output +25%.' },
  { id: 'railnet', name: 'Trunk railways', res: 24, cost: 220, txt: 'Railways and roads cost 15% less.' },
  { id: 'fertiliser', name: 'Chemical fertiliser', res: 28, cost: 220, req: 'medicine', txt: 'Harvests +8%.' },
  { id: 'mgun', name: 'Machine guns', res: 18, cost: 180, txt: 'Unlocks Machine-gun companies in the shop.' },
  { id: 'subs', name: 'Practical submarines', res: 15, cost: 190, txt: 'Unlocks submarines in the shop.' },
  { id: 'oilengine', name: 'Internal combustion', res: 30, cost: 260, req: 'steelmill', txt: 'Oil output +20%.' },
  { id: 'bankcentral', name: 'Central banking', res: 24, cost: 200, txt: 'Loan interest 1.5 points cheaper.' },
  { id: 'elec', name: 'Electrification', res: 40, cost: 380, req: 'radio', txt: 'Industry grows 30% faster.' },
  { id: 'dread', name: 'Dreadnought battleships', res: 35, cost: 420, req: 'steelmill', txt: 'Unlocks Dreadnoughts (power 8) in the shop.' },
  { id: 'air', name: 'Aviation', res: 45, cost: 420, req: 'oilengine', txt: 'Unlocks Aeroplane squadrons in the shop.' }
];
const TECHBY = Object.fromEntries(TECH.map(t => [t.id, t]));
const TERRF = { m: 2.0, M: 2.4, r: 1.9, w: 1.7, e: 1.3, t: 1.1, p: .9, d: 1.0, s: .9, g: .6, i: 1.2 };
const fleetOf = n => { const m = n.military || {}; return num(m.Battleships) * 3 + num(m.Dreadnoughts) * 6 + num(m.Cruisers) * 1.5 + num(m.Destroyers) * .7 + num(m.Submarines) * .5 };
const rkey = (a, b) => a < b ? a + '|' + b : b + '|' + a;
const rel = (db, a, b) => num((db.relations || {})[rkey(a, b)]);
const addRel = (db, a, b, d) => { db.relations = db.relations || {}; const k = rkey(a, b); db.relations[k] = r1(clamp(num(db.relations[k]) + d, -100, 100)) };
const nm = (db, id) => (db.nations.find(n => n.id === id) || { name: '?' }).name;
const nof = (db, id) => db.nations.find(n => n.id === id);
const memberIds = o => (o.members || []).filter(Boolean);

// ---------------- data upkeep (run on load and every month) ----------------
function ensureW(db) {
  for (const c of ['loans', 'votes', 'sanctions', 'blockades', 'colonies', 'decisions', 'intel']) db[c] = Array.isArray(db[c]) ? db[c] : [];
  db.relations = db.relations && typeof db.relations === 'object' ? db.relations : {};
  db.settings.endYear = db.settings.endYear || 1925;
  for (const n of db.nations) { for (const [k, v] of [['press', 50], ['franchise', 30], ['standing', 100], ['spies', 0]]) if (!isFinite(+n[k]) || n[k] === '') n[k] = v; n.sim = n.sim || {}; n.sim.w = n.sim.w || {} }
  for (const c of db.companies) { if (!CK[c.kind]) c.kind = kindOfText(c.industry); c.stakes = c.stakes && typeof c.stakes === 'object' ? c.stakes : {}; c.cartel = !!c.cartel; c.nationalised = !!c.nationalised; c.strike = num(c.strike); c.scandal = num(c.scandal); c.value = num(c.value); c.employees = num(c.employees) }
  for (const o of db.organisations) { const ids = []; for (const m of o.members || []) { const n = db.nations.find(x => x.id === m || x.name.toLowerCase() === String(m).toLowerCase()); if (n && !ids.includes(n.id)) ids.push(n.id) } const f = nof(db, o.nation); if (f && !ids.includes(f.id)) ids.push(f.id); o.members = ids; o.dues = num(o.dues); o.funds = num(o.funds); o.cap = num(o.cap); o.arrears = o.arrears || {} }
  const TP = { 'Socialism': 42, 'Liberal Republicanism': 24, 'Constitutional Monarchism': 30, 'Absolute Monarchism': 36, 'Imperialism': 34, 'Agrarianism': 22, 'Nationalism': 32 };
  for (const p of db.parties) { if (!isFinite(+p.taxPref) || p.taxPref === '' || p.taxPref == null) p.taxPref = TP[p.ideology] || 30; p.funds = num(p.funds); p.inGovernment = !!p.inGovernment; p.coalition = !!p.coalition; p.demand = p.demand || '' }
  for (const r of db.rebellions) { r.kind = r.kind || (r.auto ? 'uprising' : 'uprising'); r.funds = num(r.funds); r.sponsor = r.sponsor || '' }
}

// ---------------- company economics ----------------
function coProfit(db, c, h) {
  const K = CK[c.kind] || CK.general;
  const P = num(c.value) * .008 * K.k * (c.cartel ? 1.35 : 1) * (c.strike > 0 ? .2 : 1) * (c.scandal > 0 ? .8 : 1) * sim.eff(num(h.morale, 70));
  if (c.nationalised) return { P, toState: P * .8, div: {}, ret: 0 };
  const patron = c.patron && (db.parties || []).find(p => p.id === c.patron && p.nation === h.id && p.inGovernment);
  const tax = P * clamp(num(h.taxRate), 0, 100) / 100 * .9 * (patron ? .5 : 1), A = P - tax, div = {}; let sh = 0;
  for (const inv in c.stakes) { const s = clamp(num(c.stakes[inv]), 0, 100); if (s > 0) { div[inv] = A * s / 100 * .9; sh += s } }
  return { P, toState: tax, div, ret: A * (1 - sh / 100) };
}
const blockCut = (db, A, b) => { const by = nof(db, b.by), t = nof(db, b.target); if (!by || !t) return 0; const fb = fleetOf(by), ft = fleetOf(t) * .8, st = A.stats[t.id] || {};
  let cut = clamp(fb / (fb + ft + 3), 0, .9) * clamp((st.coastal || 0) * 2.2 + .2, .2, 1); if (fb < 6) cut = 0;
  const lg = (db.organisations || []).some(o => okind(o) === 'shipping' && memberIds(o).includes(t.id) && memberIds(o).includes(by.id)); return lg ? 0 : cut };
const hasWar = (db, a, b) => (db.wars || []).some(w => /^active/i.test(w.status) && (w.nation === a && w.opponent === b || w.nation === b && w.opponent === a));

// ---------------- per-nation modifiers that sim.calc reads ----------------
const WZ = { inc: { co: 0, div: 0 }, up: { loans: 0, dues: 0, fleet: 0, colonies: 0 }, tm: 1, tb: 1, disc: { ship: 0, arms: 0, rail: 0, cartel: 0 }, mine: 0, railG: 0, gdp: 0, mo: {}, t: {}, rg: 0, relief: 0, blk: 0, taxCap: 100, debt: 0, rate: 0, infl: {}, kv: {}, deathMul: 1, foodMul: 1, outMul: {}, indMul: 1, steelMul: 1 };
function build(db, A) {
  const W = {}, nmap = {}; for (const n of db.nations) nmap[n.id] = n;
  for (const n of db.nations) { const w = W[n.id] = { inc: { co: 0, div: 0 }, up: { loans: 0, dues: 0, fleet: 0, colonies: 0 }, tm: 1, tb: 1, disc: { ship: 0, arms: 0, rail: 0, cartel: 0 }, mine: 0, railG: 0, gdp: 0, mo: {}, t: {}, rg: 0, relief: 0, blk: 0, taxCap: 100, debt: 0, rate: 0, infl: {}, kv: {}, deathMul: 1, foodMul: 1, outMul: {}, indMul: 1, steelMul: 1, emp: 0, cartel: 0, strikes: 0, foreign: {}, tot: 0 };
    for (const t of n.tech || []) w.t[t] = 1 }
  for (const c of db.companies) { const h = nmap[c.nation]; if (!h) continue; const w = W[h.id], gm = Math.max(1, num(h.gdp) * 100), r = num(c.value) / gm, K = c.kind || 'general';
    w.tot += num(c.value); w.kv[K] = (w.kv[K] || 0) + r; w.emp += num(c.employees);
    const p = coProfit(db, c, h); w.inc.co += p.toState; for (const inv in p.div) if (W[inv]) W[inv].inc.div += p.div[inv];
    if (c.cartel && !c.nationalised) w.cartel += r; if (c.strike > 0) w.strikes++;
    for (const inv in c.stakes) if (!c.nationalised) w.foreign[inv] = (w.foreign[inv] || 0) + num(c.value) * num(c.stakes[inv]) / 100 }
  for (const n of db.nations) { const w = W[n.id], gm = Math.max(1, num(n.gdp) * 100), R = Object.values(w.kv).reduce((a, b) => a + b, 0), kv = w.kv;
    w.disc.ship = Math.min(.25, (kv.shipyard || 0) * 1.5); w.disc.arms = Math.min(.25, (kv.arms || 0) * 1.5); w.disc.rail = Math.min(.2, (kv.railway || 0) * 1) + (w.t.railnet ? .15 : 0); w.railG = Math.min(.25, (kv.railway || 0) * 1.2);
    w.mine = Math.min(.35, (kv.mining || 0) * .8); w.tm += Math.min(.1, (kv.trade || 0) * 1.2);
    w.gdp = .018 * Math.min(1.5, R) + .01 * Math.min(1, w.emp / Math.max(1, num(n.pop, 1) * 500)); w.tb = 1 + .06 * Math.min(1.5, R) + .05 * Math.min(1, w.emp / Math.max(1, num(n.pop, 1) * 400));
    if (w.cartel > 0) { w.disc.cartel = Math.min(.25, w.cartel * 1.5); w.mo.cartel = -Math.min(4, 25 * w.cartel + 1) }
    if (w.strikes) w.mo.strikes = -Math.min(4, w.strikes * 1.5);
    for (const inv in w.foreign) { const s = w.tot ? w.foreign[inv] / w.tot : 0; w.infl[inv] = r3(s); if (s >= .4) w.mo.foreign = -2 }
    // technology
    if (w.t.radio) w.mo.tech = 2; if (w.t.medicine) w.deathMul = .65; if (w.t.fertiliser) w.foodMul = 1.08; if (w.t.oilengine) w.outMul.Oil = 1.2; if (w.t.elec) w.indMul = 1.3; if (w.t.steelmill) w.steelMul = 1.25;
    // loans
    let pr = 0, int = 0; for (const l of db.loans) if (l.nation === n.id && l.status === 'active') { pr += l.principal; int += l.principal * Math.max(.5, l.rate - (w.t.bankcentral ? 1.5 : 0)) / 1200 + l.principal / Math.max(1, l.left) }
    w.up.loans = int; w.debt = pr / gm; if (pr > 0) w.mo.loans = -Math.min(10, w.debt * 14);
    // colonies cost money to hold
    w.up.colonies = (A.stats[n.id] ? A.stats[n.id].colonyCells || 0 : 0) * .12;
    // standing abroad
    w.tm *= clamp(.85 + .15 * num(n.standing, 100) / 100, .8, 1.05);
    // wider political state
    w.mo.press = (num(n.press, 50) - 50) / 50 * 2; w.mo.vote = clamp(.07 * (num(n.franchise, 30) - 30), -3, 5);
    const parts = db.parties.filter(p => p.nation === n.id);
    if (parts.length) { const tot = parts.reduce((a, p) => a + num(p.seats), 0) || 1, sg = parts.filter(p => p.inGovernment).reduce((a, p) => a + num(p.seats), 0) / tot * 100; w.mo.parl = clamp((sg - 50) * .12, -6, 5); const cp = parts.filter(p => p.inGovernment && p.coalition); if (cp.length) w.taxCap = Math.min(...cp.map(p => num(p.taxPref, 30) + 10)); w.govShare = r1(sg) }
  }
  // organisations
  for (const o of db.organisations) { const mem = memberIds(o), k = okind(o);
    for (const id of mem) { const w = W[id]; if (!w) continue; w.up.dues += num(o.dues);
      if (k === 'trade') w.tm += .04 + .01 * (Math.min(mem.length, 5) - 1); if (k === 'science') w.rg += mem.length >= 2 ? .1 : 0; if (k === 'relief') w.relief = 1; if (k === 'shipping') w.tm += .02 } }
  // embargoes and blockades
  for (const s of db.sanctions) if (s.status === 'active' && W[s.target]) { W[s.target].tm -= .2; W[s.target].mo.embargo = Math.max(-3, (W[s.target].mo.embargo || 0) - 1) }
  for (const b of db.blockades) if (b.status === 'active') { const cut = blockCut(db, A, b); if (W[b.target]) { W[b.target].tm -= .45 * cut; W[b.target].blk = Math.max(W[b.target].blk, cut) } const by = nmap[b.by]; if (W[b.by] && by) W[b.by].up.fleet += .06 * fleetOf(by) }
  for (const id in W) W[id].tm = clamp(W[id].tm, .3, 1.4);
  return W;
}

// ---------------- the monthly step (after every nation has had its turn) ----------------
const secede = (db, A, r, g) => {
  const P = nof(db, r.nation); if (!P) return null;
  const cells = []; const i = A.idx[P.id]; if (i == null) return null;
  const cap = geo.cellOfPct(P.x, P.y), cx = cap % geo.W, cy = (cap / geo.W) | 0; let best = -1, bd = -1;
  for (let c = 0; c < geo.N; c++) if (A.own[c] === i && A.zone[c] === 1) { const dx = c % geo.W - cx, dy = ((c / geo.W) | 0) - cy, sc = Math.sqrt(dx * dx + dy * dy) * (TERRF[geo.ch(c)] || 1) * (r.region != null && r.region === c ? 3 : 1); if (sc > bd) { bd = sc; best = c } }
  if (best < 0) return null; const at = geo.pctOfCell(r.region != null && A.own[r.region] === i ? r.region : best), L = Math.max(10, Math.round(num(P.land) * .22)), f = L / Math.max(1, num(P.land));
  const col = ['#7a3b3b', '#3b6b7a', '#7a7a3b', '#5b3b7a', '#3b7a5b', '#7a5b3b'][hash(r.id) % 6];
  const base = P.name.replace(/^(Republic of|Kingdom of|Sultanate of|Duchy of|Cordovan|Eastern)\s+/i, '').replace(/\s+(Empire|Union|Tsardom)$/i, '');
  const N = { id: rid(), name: 'Free State of ' + base, ruler: r.leader || 'Provisional Council', capital: 'Freetown', government: 'Provisional Republic', ideology: IDEO[r.ideology] ? r.ideology : 'Liberal Republicanism', color: col, x: at.x, y: at.y,
    gdp: r1(num(P.gdp) * f * .8), research: r1(num(P.research) * .6), industry: r1(num(P.industry) * .5), infrastructure: r1(num(P.infrastructure) * .5), land: L, pop: r3(num(P.pop) * f * .9), power: r1(num(P.power) * .15), taxRate: 25, treasury: r1(Math.max(0, num(P.treasury)) * f * .5),
    morale: 70, welfare: 0, agri: 0, survey: 20, tech: [], resources: {}, military: {}, allies: {}, blurb: 'Born from the ' + r.name + '.' };
  for (const k in P.military) { N.military[k] = r1(num(P.military[k]) * .12); P.military[k] = r1(num(P.military[k]) * .88) }
  P.land = Math.max(10, Math.round(num(P.land) - L)); P.pop = r3(num(P.pop) * (1 - f * .9)); P.gdp = r1(num(P.gdp) * (1 - f * .8)); P.treasury = r1(num(P.treasury) - Math.max(0, num(P.treasury)) * f * .5);
  sim.ensure(N); db.nations.push(N); addRel(db, P.id, N.id, -60); r.status = 'Victorious'; r.strength = 100; r.nation2 = N.id;
  addNews(db, 'secession', `SECESSION! The ${r.name} triumphs: ${N.name} proclaims independence from ${P.name}, carrying off ${L * 1000} km² of territory.`, P.id, g); return N };

function post(db, A, ctx, month, g, vt) {
  const rnd = mulberry(hash('w:' + month)), nmap = {}; for (const n of db.nations) nmap[n.id] = n;
  // --- companies: growth, strikes, scandals, patron gifts, bank income
  for (const c of db.companies) { const h = nmap[c.nation]; if (!h) continue; const w = ctx.w[h.id] || WZ, p = coProfit(db, c, h), gr = num(h.sim && h.sim.c ? h.sim.c.gdpRate : 0);
    c.value = r1(Math.max(.1, num(c.value) * (1 + gr / 12) + p.ret * .6));
    if (c.strike > 0) { c.strike--; if (!c.strike) addNews(db, 'order', `The strike at ${c.name} ends.`, h.id, g) } else if (num(h.morale) < 60 && rnd() < .18) { c.strike = 2; addNews(db, 'strike', `Workers at ${c.name} walk out in ${h.name}: output at a standstill.`, h.id, g) }
    if (c.scandal > 0) c.scandal--;
    if (rnd() < .004 + (c.cartel ? .02 : 0) + (c.patron ? .004 : 0)) { c.scandal = 4; c.value = r1(c.value * .85); h.morale = clamp(num(h.morale) - 2, 0, 100);
      addNews(db, 'scandal', c.cartel ? `CARTEL EXPOSED: ${c.name} is caught fixing prices in ${h.name}; the public demands it be broken up.` : `Scandal at ${c.name}: ${h.name}'s papers allege fraud and bribery.`, h.id, g);
      const pt = c.patron && db.parties.find(x => x.id === c.patron); if (pt) { pt.seats = Math.max(1, r1(num(pt.seats) - 4)); addNews(db, 'scandal', `${pt.name} is tarred by its donor's scandal and loses ground.`, h.id, g) } }
    if (c.patron) { const pt = db.parties.find(x => x.id === c.patron && x.nation === h.id); if (pt) pt.funds = r1(num(pt.funds) + p.P * .08) } }
  // --- loans: bank collects, borrowers pay down, insolvent states default
  for (const l of db.loans) if (l.status === 'active') { const n = nmap[l.nation], bank = db.companies.find(x => x.id === l.bank); if (!n) { l.status = 'void'; continue }
    const w = ctx.w[n.id] || WZ, int = l.principal * Math.max(.5, l.rate - (w.t.bankcentral ? 1.5 : 0)) / 1200, am = l.principal / Math.max(1, l.left); l.principal = r1(l.principal - am); l.left--; if (bank) bank.value = r1(num(bank.value) + int * .7);
    if (l.principal <= .5 || l.left <= 0) { l.status = 'paid'; addNews(db, 'finance', `${n.name} repays its loan from ${bank ? bank.name : 'its bank'}.`, n.id, g) } }
  for (const n of db.nations) { const S = n.sim.w = n.sim.w || {}, act = db.loans.filter(l => l.nation === n.id && l.status === 'active'); if (!act.length) { S.insolv = 0; continue }
    const inc = n.sim.c ? n.sim.c.income.total : 10; S.insolv = num(n.treasury) < -5 * Math.max(5, inc) ? num(S.insolv) + 1 : 0; if (S.insolv >= 3) defaultLoans(db, n, g) }
  // --- organisations: dues, famine relief, arms conference cheats
  for (const o of db.organisations) { const mem = memberIds(o), k = okind(o);
    for (const id of mem.slice()) { const n = nmap[id]; if (!n) { o.members = o.members.filter(x => x !== id); continue }
      if (num(o.dues) > 0) { if (num(n.treasury) < -3 * num(o.dues) - 20) { o.arrears[id] = num(o.arrears[id]) + 1; if (o.arrears[id] >= 3) { o.members = o.members.filter(x => x !== id); delete o.arrears[id]; addNews(db, 'org', `${n.name} is struck off the ${o.name} for unpaid dues.`, id, g) } } else { o.funds = r1(num(o.funds) + num(o.dues)); o.arrears[id] = 0 } } }
    if (k === 'relief' && o.funds >= 120) for (const id of o.members) { const n = nmap[id]; if (n && n.sim.c && n.sim.c.famine > .1 && o.funds >= 120) { o.funds = r1(o.funds - 120); n.resources.Grain = r1(num(n.resources.Grain) + 4000); addNews(db, 'org', `The ${o.name} ships grain relief to famine-struck ${n.name}.`, id, g) } }
    if (k === 'arms' && num(o.cap) > 0) for (const id of o.members) { const n = nmap[id]; if (n && num(n.military.Battleships) > o.cap) { n.standing = r1(clamp(num(n.standing, 100) - 2, 0, 100)); n.sim.w.cheat = num(n.sim.w.cheat) + 1;
      if (n.sim.w.cheat % 6 === 1) { addNews(db, 'org', `${n.name} is caught building battleships beyond the ${o.cap}-ship cap set by the ${o.name}!`, id, g); for (const m of o.members) if (m !== id) addRel(db, id, m, -4) } } } }
  // --- votes
  for (const v of db.votes) if (v.status === 'open') { const o = db.organisations.find(x => x.id === v.org); if (!o) { v.status = 'void'; continue }
    const elig = memberIds(o).filter(x => x !== v.target && x !== v.other); v.yes = v.yes.filter(x => elig.includes(x)); v.no = v.no.filter(x => elig.includes(x));
    if (month < v.closes && v.yes.length + v.no.length < elig.length) continue;
    const pass = elig.length > 0 && v.yes.length > elig.length / 2; v.status = pass ? 'passed' : 'failed'; if (pass) applyVote(db, o, v, month, g); else addNews(db, 'org', `The ${o.name} rejects the motion to ${VOTE_TYPES[v.type].toLowerCase()}${v.target ? ' (' + nm(db, v.target) + ')' : ''}.`, v.target || null, g) }
  for (const s of db.sanctions) if (s.status === 'active' && month >= s.until) { s.status = 'expired'; addNews(db, 'org', `The embargo on ${nm(db, s.target)} lapses.`, s.target, g) }
  db.votes = db.votes.filter(v => v.status === 'open' || month - num(v.closes) < 24).slice(-120);
  // --- blockades end when the fleet is gone or the quarrel is over
  for (const b of db.blockades) if (b.status === 'active') { const by = nmap[b.by], t = nmap[b.target]; if (!by || !t || fleetOf(by) < 6 || (!hasWar(db, b.by, b.target) && rel(db, b.by, b.target) > -20)) { b.status = 'lifted'; addNews(db, 'war', `The blockade of ${t ? t.name : 'a coast'} is lifted.`, b.target, g) } }
  // --- parties, coalitions, elections
  for (const n of db.nations) parties(db, n, ctx, month, g, rnd);
  // --- rebellions
  rebellions(db, A, ctx, month, g, vt, rnd);
  // --- relations drift towards calm; standing recovers slowly
  for (const k in db.relations) { db.relations[k] = r1(db.relations[k] * .985); if (Math.abs(db.relations[k]) < .5) delete db.relations[k] }
  for (const n of db.nations) { if (num(n.standing, 100) < 100) n.standing = r1(Math.min(100, num(n.standing, 100) + .4));
    // foreign influence makes the investor friendlier and the host warier
    const w = ctx.w[n.id]; if (w) for (const inv in w.infl) if (w.infl[inv] >= .25 && nmap[inv]) addRel(db, n.id, inv, 1.5);
    // propaganda is exposed
    const S = n.sim.w; S.prop = (S.prop || []).filter(p => { if (month < p.at) return true; return false });
    decisions(db, n, ctx, month, g, rnd);
    // coalition partners cap taxes
    const cap = (ctx.w[n.id] || WZ).taxCap; if (n.taxRate > cap) { n.taxRate = cap; addNews(db, 'politics', `Coalition partners force ${n.name} to cap taxes at ${Math.round(cap)}%.`, n.id, g) }
    n.sim.prestige = prestige(db, n, A, ctx); }
  // --- end of the era
  if (!db.winner && g >= Date.UTC(db.settings.endYear, 0, 1)) { const top = db.nations.slice().sort((a, b) => b.sim.prestige - a.sim.prestige); if (top[0]) { db.winner = { nation: top[0].id, name: top[0].name, g, scores: top.map(n => [n.id, n.name, r1(n.sim.prestige)]) }; addNews(db, 'victory', `THE AGE ENDS: ${top[0].name} stands highest among the powers with ${r1(top[0].sim.prestige)} prestige.`, top[0].id, g) } }
}

function defaultLoans(db, n, g) {
  for (const l of db.loans) if (l.nation === n.id && l.status === 'active') { l.status = 'defaulted'; const bank = db.companies.find(x => x.id === l.bank); if (bank) { bank.value = r1(Math.max(.5, num(bank.value) - l.principal * .7)); addRel(db, n.id, bank.nation, -30) } }
  n.standing = r1(clamp(num(n.standing, 100) - 15, 0, 100)); n.sim.mods.push({ k: 'gdp', v: -.01, left: 24 }); n.sim.w.insolv = 0;
  addNews(db, 'finance', `DEFAULT! ${n.name} cannot pay its creditors and repudiates its loans. Banks tremble and its good name suffers.`, n.id, g) }
function applyVote(db, o, v, month, g) {
  const T = v.target, tn = nm(db, T);
  if (v.type === 'sanction') { db.sanctions.push({ id: rid(), org: o.id, target: T, from: month, until: month + 24, status: 'active' }); addNews(db, 'org', `EMBARGO: the ${o.name} votes to cut off ${tn}. Its trade income will suffer.`, T, g); for (const y of v.yes) addRel(db, T, y, -12) }
  else if (v.type === 'lift') { for (const s of db.sanctions) if (s.status === 'active' && s.target === T) s.status = 'lifted'; addNews(db, 'org', `The ${o.name} lifts the embargo on ${tn}.`, T, g) }
  else if (v.type === 'armscap') { o.cap = clamp(Math.round(num(v.value)), 0, 40); addNews(db, 'org', `The ${o.name} caps battleships at ${o.cap} per member. Cheaters will lose standing.`, null, g) }
  else if (v.type === 'expel') { o.members = o.members.filter(x => x !== T); addNews(db, 'org', `${tn} is expelled from the ${o.name}.`, T, g) }
  else if (v.type === 'arbitrate') { const A_ = nof(db, v.target), B_ = nof(db, v.other); if (!A_ || !B_) return; const fav = v.favour === 'other' ? B_ : A_, lose = fav === A_ ? B_ : A_, mv = Math.round(num(lose.land) * .03 * 10) / 10;
    fav.land = r1(num(fav.land) + mv); lose.land = r1(Math.max(10, num(lose.land) - mv)); fav.standing = r1(Math.min(100, num(fav.standing, 100) + 3)); lose.standing = r1(clamp(num(lose.standing, 100) - 3, 0, 100));
    addRel(db, A_.id, B_.id, 35); for (const w of db.wars) if (/^active/i.test(w.status) && (w.nation === A_.id && w.opponent === B_.id || w.nation === B_.id && w.opponent === A_.id)) w.status = 'Settled by arbitration';
    addNews(db, 'org', `The ${o.name} rules on the ${A_.name}-${B_.name} border: ${mv * 1000} km² pass to ${fav.name}. Any war between them is ended.`, fav.id, g) }
}

// ---------------- parties ----------------
function shift(parts, from, to, pts) { // move seat points from `from` parties to `to` parties pro rata
  const fs = from.reduce((a, p) => a + num(p.seats), 0); if (!fs || !to.length) return; pts = Math.min(pts, fs * .9);
  for (const p of from) p.seats = r2(num(p.seats) - pts * num(p.seats) / fs); const ts = to.reduce((a, p) => a + num(p.seats), 0) || to.length; for (const p of to) p.seats = r2(num(p.seats) + pts * (num(p.seats) || 1) / ts) }
const normSeats = parts => { const t = parts.reduce((a, p) => a + Math.max(0, num(p.seats)), 0); if (t > 0) for (const p of parts) p.seats = r2(Math.max(0, num(p.seats)) / t * 100) };
function parties(db, n, ctx, month, g, rnd) {
  const ps = db.parties.filter(p => p.nation === n.id); if (!ps.length) return; const S = n.sim.w; normSeats(ps);
  if (!isFinite(+S.lastElection)) S.lastElection = month;
  if (!ps.some(p => p.inGovernment)) { const top = ps.slice().sort((a, b) => b.seats - a.seats)[0]; top.inGovernment = true }
  const gov = ps.filter(p => p.inGovernment), opp = ps.filter(p => !p.inGovernment), c = ctx.w[n.id] || WZ, cc = n.sim.c || { T0: 40 };
  // opposition grows when taxes are high or the people are unhappy, shrinks when things go well
  if (opp.length && gov.length) { const stress = clamp((num(n.taxRate) - num(cc.T0, 40)) / 40, 0, 1) * .6 + clamp((60 - num(n.morale)) / 40, 0, 1) * .8, d = (.4 + 2.2 * stress) * (.5 + num(n.press, 50) / 100) + .1 * (num(n.franchise, 30) - 30) / 30;
    if (num(n.morale) >= 80 && stress < .1) shift(ps, opp, gov, .5); else shift(ps, gov, opp, Math.max(0, d)) }
  // party war chests buy votes
  for (const p of ps) if (p.funds > 0) { const s = Math.min(p.funds, 12); p.funds = r1(p.funds - s); const others = ps.filter(x => x !== p); shift(ps, others, [p], s / 25) }
  const sg = gov.reduce((a, p) => a + num(p.seats), 0);
  if (sg < 50) { S.weak = num(S.weak) + 1; if (S.weak === 1 && !db.decisions.some(d => d.nation === n.id && d.kind === 'coalition' && d.status === 'open')) { const pt = opp.slice().sort((a, b) => b.seats - a.seats)[0];
      if (pt) db.decisions.push({ id: rid(), nation: n.id, kind: 'coalition', party: pt.id, title: 'A weak government', created: month, expires: month + 6, status: 'open', dflt: 'no',
        text: `The government holds only ${Math.round(sg)}% of the seats. ${pt.name} (${Math.round(pt.seats)}%) will join a coalition if taxes are capped at ${Math.round(num(pt.taxPref, 30) + 10)}%.`,
        opts: [{ id: 'yes', label: 'Form a coalition', desc: `Stability returns, but ${pt.name} caps taxes at ${Math.round(num(pt.taxPref, 30) + 10)}%.` }, { id: 'no', label: 'Govern alone', desc: 'Morale suffers while the government is weak.' }] }) }
    if (S.weak >= 12) { S.lastElection = month - 48; S.weak = 0; addNews(db, 'politics', `The weak government of ${n.name} collapses; fresh elections are called.`, n.id, g) } } else S.weak = 0;
  if (month - S.lastElection >= 48) election(db, n, ps, ctx, month, g, rnd);
}
function election(db, n, ps, ctx, month, g, rnd) {
  const S = n.sim.w, cc = n.sim.c || { T0: 40 }, B = (S.prop || []).reduce((a, p) => a + p.b, 0);
  const sc = ps.map(p => ({ p, v: Math.max(.5, num(p.seats) + (rnd() - .5) * 8 + (p.inGovernment ? (num(n.morale) - 60) * .18 - (num(n.taxRate) - num(cc.T0, 40)) * .12 + B * .6 : 0) + num(p.funds) * .05) }));
  const tot = sc.reduce((a, x) => a + x.v, 0); for (const x of sc) x.p.seats = r2(x.v / tot * 100);
  const w = sc.slice().sort((a, b) => b.p.seats - a.p.seats)[0].p, was = ps.find(p => p.inGovernment); for (const p of ps) { p.inGovernment = p === w; p.coalition = false; p.funds = 0 }
  S.lastElection = month; S.weak = 0;
  let t = `ELECTION in ${n.name}: ${w.name} wins ${Math.round(w.seats)}% of the seats` + (was && was !== w ? `, ousting ${was.name}.` : ', keeping power.');
  if (w !== was) { if (isFinite(+w.taxPref)) { t += ` Its mandate: taxes ${Math.round(w.taxPref)}%.`; n.taxRate = clamp(Math.round(num(w.taxPref)), 0, 100) }
    if (IDEO[w.ideology] && w.ideology !== n.ideology) { t += ` The state turns ${w.ideology}.`; n.ideology = w.ideology } n.morale = clamp(num(n.morale) + 2, 0, 100) }
  addNews(db, 'politics', t, n.id, g);
}

// ---------------- rebellions ----------------
function rebellions(db, A, ctx, month, g, vt, rnd) {
  for (const r of db.rebellions.slice()) { if (r.status !== 'Active') continue; const n = nof(db, r.nation); if (!n) { r.status = 'Quelled'; continue }
    const st = A.stats[n.id] || { frac: {} }, f = st.frac || {};
    const tf = r.region != null && geo.isLand(r.region) ? (TERRF[geo.ch(r.region)] || 1) : clamp(1 + 1.3 * ((f.m || 0) + (f.M || 0) + (f.r || 0) + (f.w || 0)) + .4 * (f.e || 0) - .45 * ((f.g || 0) + .5 * (f.s || 0)), .5, 2.2);
    r.terrain = r2(tf); const m = n.military || {}, army = (num(m['Line infantry divisions']) + .25 * num(m['Field artillery batteries'])) * .6 * sim.eff(num(n.morale, 70)) * 1.2;
    const forceR = r.strength * tf * (1 + Math.min(.6, num(r.funds) / 200));
    const grow = Math.max(0, 55 - num(n.morale)) * .18 + num(r.funds) * .03 + (r.kind === 'separatist' ? 1.2 : 0), supp = army * .08 / tf;
    r.funds = r1(num(r.funds) * .8); r.strength = r1(clamp(r.strength + grow - supp, 0, 100));
    // the fighting costs the army and the people
    const loss = clamp(forceR / 100 * .02, 0, .08); for (const k of ['Line infantry divisions', 'Field artillery batteries']) if (k in m) m[k] = Math.max(0, r2(num(m[k]) * (1 - loss))); n.pop = Math.max(.01, r3(num(n.pop) * (1 - .0004 * r.strength / 10)));
    // refugees stream over the border
    if (r.strength > 20) { const nb = Object.keys((A.adj || {})[n.id] || {}).map(id => nof(db, id)).filter(Boolean); if (nb.length) { const mv = num(n.pop) * .0015 * r.strength / 100; n.pop = Math.max(.01, r3(n.pop - mv)); for (const o of nb) { o.pop = r3(num(o.pop) + mv / nb.length); o.morale = clamp(num(o.morale) - .15, 0, 100) }
      if (!r.refug) { r.refug = 1; addNews(db, 'refugees', `Refugees flee the fighting in ${n.name} for ${nb.map(x => x.name).join(' and ')}.`, n.id, g) } } }
    if (r.strength <= 2 && grow < 1) { r.status = 'Quelled'; n.morale = clamp(num(n.morale) + 3, 0, 100); addNews(db, 'order', `The army crushes the ${r.name}; the rebels scatter.`, n.id, g); continue }
    if (r.strength >= 100) { if (r.kind === 'separatist') { const N = secede(db, A, r, g); if (!N) r.status = 'Quelled' } else if (!r.auto) { r.status = 'Victorious'; addNews(db, 'revolution', `The ${r.name} overthrows the government of ${n.name}.`, n.id, g); n.morale = clamp(num(n.morale) - 15, 0, 100); n.treasury = r1(num(n.treasury) * .6) } } }
}

// ---------------- decision events ----------------
const DEC = [
  { k: 'strike', ok: n => num(n.morale) < 80 && num(n.industry) > 10, w: 3, title: 'Strikers demand a raise', text: n => `Factory workers across ${n.name} down tools and demand higher wages.`, dflt: 'troops',
    opts: [{ id: 'pay', label: 'Pay the raise', desc: 'Costs a third of a month\'s output; morale +4.', e: [{ tr: -.35 }, { mo: 4 }] },
      { id: 'talk', label: 'Negotiate', desc: 'A coin-flip: a cheap settlement, or the strike drags on.', e: [{ p: .5, ok: [{ tr: -.12 }, { mo: 2 }], bad: [{ mo: -3 }, { mod: ['gdp', -.01, 3] }] }] },
      { id: 'troops', label: 'Send in troops', desc: 'Order is restored by force: morale -5, opposition grows.', e: [{ mo: -5 }, { opp: 2.5 }, { pop: -.1 }] }] },
  { k: 'grain', ok: (n, c) => c && c.foodRatio < 1.08, w: 3, title: 'Bread riots threaten', text: n => `Bakers and housewives of ${n.name} protest the price of bread.`, dflt: 'ignore',
    opts: [{ id: 'import', label: 'Import grain', desc: 'Buys 1500 grain; costs 15% of a month\'s output.', e: [{ tr: -.15 }, { food: 1500 }, { mo: 1 }] }, { id: 'ration', label: 'Ration the stocks', desc: 'Morale -3 but no spending.', e: [{ mo: -3 }] }, { id: 'ignore', label: 'Do nothing', desc: 'Hunger spreads: morale -5.', e: [{ mo: -5 }] }] },
  { k: 'press', ok: () => true, w: 2, title: 'The press exposes corruption', text: n => `A newspaper in ${n.name} prints a damning exposé of ministers.`, dflt: 'cover',
    opts: [{ id: 'probe', label: 'Open an inquiry', desc: 'Standing +3, morale +2, press freedom +5.', e: [{ std: 3 }, { mo: 2 }, { press: 5 }] }, { id: 'censor', label: 'Censor the paper', desc: 'Press freedom -10, morale -1, the opposition is angered.', e: [{ press: -10 }, { mo: -1 }, { opp: 1.5 }] }, { id: 'cover', label: 'Cover it up', desc: 'Coin-flip: it blows over, or it blows up.', e: [{ p: .5, ok: [{ mo: 1 }], bad: [{ mo: -5 }, { std: -4 }, { opp: 2 }] }] }] },
  { k: 'rail', ok: n => num(n.infrastructure) < 70, w: 2, title: 'Railway promoters seek backing', text: n => `Promoters ask ${n.name}'s treasury to guarantee a great new railway.`, dflt: 'decline',
    opts: [{ id: 'back', label: 'Back the railway', desc: 'Costs 40% of a month\'s output; infrastructure +1.5.', e: [{ tr: -.4 }, { inf: 1.5 }] }, { id: 'decline', label: 'Decline', desc: 'Nothing happens.', e: [] }] },
  { k: 'mutiny', ok: (n, c) => num(n.morale) < 62 || num(n.treasury) < 0, w: 3, title: 'Murmurs in the barracks', text: n => `Soldiers in ${n.name} grumble over arrears of pay.`, dflt: 'ignore',
    opts: [{ id: 'pay', label: 'Pay the arrears', desc: 'Costs 30% of a month\'s output.', e: [{ tr: -.3 }] }, { id: 'punish', label: 'Punish ringleaders', desc: 'Army -5%, morale -2.', e: [{ mil: -5 }, { mo: -2 }] }, { id: 'ignore', label: 'Ignore it', desc: 'Desertions: army -10%.', e: [{ mil: -10 }] }] },
  { k: 'reform', ok: n => num(n.franchise, 30) < 80, w: 2, title: 'Reformers petition for the vote', text: n => `Crowds in ${n.name}'s capital demand a wider franchise.`, dflt: 'refuse',
    opts: [{ id: 'extend', label: 'Extend the vote', desc: 'Franchise +10, morale +3, the opposition gains 3 points.', e: [{ fran: 10 }, { mo: 3 }, { opp: 3 }] }, { id: 'refuse', label: 'Refuse', desc: 'Morale -2, the opposition gains 1.5 points.', e: [{ mo: -2 }, { opp: 1.5 }] }] },
  { k: 'plague', ok: (n, c) => c && c.famine < .2, w: 2, title: 'Doctors warn of an outbreak', text: n => `Physicians warn that fever is spreading in ${n.name}'s ports.`, dflt: 'ignore',
    opts: [{ id: 'quarantine', label: 'Quarantine the ports', desc: 'Costs 25% of a month\'s output; fewer deaths for 4 months.', e: [{ tr: -.25 }, { mod: ['death', -.006, 4] }] }, { id: 'ignore', label: 'Do nothing', desc: 'Deaths rise and morale falls.', e: [{ mod: ['death', .012, 3] }, { mo: -2 }] }] },
  { k: 'concession', ok: () => true, w: 2, title: 'A syndicate seeks a concession', text: n => `A foreign syndicate offers ${n.name} a lump sum for a trading concession.`, dflt: 'refuse',
    opts: [{ id: 'grant', label: 'Grant it', desc: 'Receive half a month\'s output now; standing -2, morale -1.', e: [{ tr: .5 }, { std: -2 }, { mo: -1 }] }, { id: 'refuse', label: 'Refuse', desc: 'Nothing changes.', e: [] }] }
];
function decisions(db, n, ctx, month, g, rnd) {
  for (const d of db.decisions) if (d.nation === n.id && d.status === 'open' && month >= d.expires) resolveDecision(db, n, d, d.dflt, month, g, true);
  const open = db.decisions.filter(d => d.nation === n.id && d.status === 'open').length; db.decisions = db.decisions.filter(d => d.status === 'open' || month - num(d.expires) < 12).slice(-300);
  if (open >= 2 || rnd() > .1) return; const c = n.sim.c || null, ok = DEC.filter(t => t.ok(n, c) && !db.decisions.some(d => d.nation === n.id && d.status === 'open' && d.kind === t.k));
  const tot = ok.reduce((a, t) => a + t.w, 0); if (!tot) return; let x = rnd() * tot, t = ok[0]; for (const o of ok) { x -= o.w; if (x <= 0) { t = o; break } }
  db.decisions.push({ id: rid(), nation: n.id, kind: t.k, title: t.title, text: t.text(n), created: month, expires: month + 6, status: 'open', dflt: t.dflt, opts: t.opts.map(o => ({ id: o.id, label: o.label, desc: o.desc })) });
}
function applyEff(db, n, effs, rnd) {
  const gm = Math.max(5, num(n.gdp) * 100 / 12);
  for (const e of effs) { if (e.p != null) { applyEff(db, n, rnd() < e.p ? e.ok : e.bad, rnd); continue }
    if (e.tr) n.treasury = r1(num(n.treasury) + e.tr * gm); if (e.mo) n.morale = clamp(num(n.morale) + e.mo, 0, 100); if (e.pop) n.pop = Math.max(.01, r3(num(n.pop) * (1 + e.pop / 100)));
    if (e.inf) n.infrastructure = r2(clamp(num(n.infrastructure) + e.inf, 0, 100)); if (e.std) n.standing = r1(clamp(num(n.standing, 100) + e.std, 0, 100)); if (e.press) n.press = clamp(num(n.press, 50) + e.press, 0, 100); if (e.fran) n.franchise = clamp(num(n.franchise, 30) + e.fran, 0, 100);
    if (e.food) n.resources.Grain = r1(num(n.resources.Grain) + e.food); if (e.mod) n.sim.mods.push({ k: e.mod[0], v: e.mod[1], left: e.mod[2] });
    if (e.mil) for (const k in n.military) n.military[k] = Math.max(0, r2(num(n.military[k]) * (1 + e.mil / 100)));
    if (e.opp) { const ps = db.parties.filter(p => p.nation === n.id), gv = ps.filter(p => p.inGovernment), op = ps.filter(p => !p.inGovernment); if (gv.length && op.length) shift(ps, gv, op, e.opp) } } }
function resolveDecision(db, n, d, opt, month, g, auto) {
  d.status = 'done'; d.pick = opt; d.by = auto ? 'time ran out' : 'decided'; const rnd = mulberry(hash(d.id));
  if (d.kind === 'coalition') { const pt = db.parties.find(p => p.id === d.party);
    if (opt === 'yes' && pt) { pt.inGovernment = true; pt.coalition = true; n.sim.w.weak = 0; addNews(db, 'politics', `${pt.name} joins the government of ${n.name}, with taxes capped at ${Math.round(num(pt.taxPref, 30) + 10)}%.`, n.id, g) } else n.morale = clamp(num(n.morale) - 2, 0, 100); return }
  const t = DEC.find(x => x.k === d.kind), o = t && t.opts.find(x => x.id === opt); if (o) applyEff(db, n, o.e, rnd);
  addNews(db, 'decision', `${n.name}: ${d.title.toLowerCase()} - ${o ? o.label.toLowerCase() : opt}${auto ? ' (no decision was made in time)' : ''}.`, n.id, g);
}

// ---------------- prestige ----------------
function prestige(db, n, A, ctx) {
  const st = A.stats[n.id] || {}, w = (ctx.w || {})[n.id] || WZ, T = (n.tech || []).length, orgs = db.organisations.filter(o => memberIds(o).includes(n.id)).length;
  const dflt = db.loans.filter(l => l.nation === n.id && l.status === 'defaulted').length, cols = (db.colonies || []).filter(c => c.nation === n.id).length;
  return r1(num(n.gdp) / 10 + num(n.pop) * .5 + num(n.power) * .8 + num(n.research) * .4 + num(n.industry) * .3 + num(n.infrastructure) * .2 + T * 3 + cols * 4 + orgs * 1.5 + (num(n.standing, 100) - 100) * .3 + (num(n.morale) - 60) * .1 + (w.foreign ? 0 : 0) - dflt * 6);
}

// ---------------- player actions ----------------
const E = m => ({ error: m }), ok = (o = {}) => o;
const myCo = (c, id) => { const co = c.db.companies.find(x => x.id === id); return co && (c.adm || co.nation === c.n.id) ? co : null };
const spend = (n, amt) => { if (num(n.treasury) < amt) return false; n.treasury = r1(num(n.treasury) - amt); return true };
const gmonth = n => Math.max(5, num(n.gdp) * 100 / 12);
const caught = (c, target, p, big) => { const t = nof(c.db, target); if (!t) return;
  c.db.relations[rkey(c.n.id, target)] = r1(clamp(rel(c.db, c.n.id, target) - (big ? 40 : 25), -100, 100)); c.n.spies = Math.max(0, num(c.n.spies) - 1);
  addNews(c.db, 'incident', `INCIDENT: agents of ${c.n.name} are caught ${big ? 'stirring rebellion' : 'spying'} in ${t.name}. ${t.name} protests; relations sour.`, target, c.g) };
const ACT = {
  coFund(c) { const co = myCo(c, c.b.company); if (!co) return E('Not your company'); const a = clamp(num(c.b.amount), 1, 5000), host = nof(c.db, co.nation);
    if (!c.adm && num(co.value) + a > num(host.gdp) * 100 * .15) return E('A company may not hold more than 15% of your yearly GDP'); if (!spend(host, a)) return E('Not enough in the treasury'); co.value = r1(num(co.value) + a); co.employees = r1(num(co.employees) + a / 40); return ok({ value: co.value }) },
  coCartel(c) { const co = myCo(c, c.b.company); if (!co) return E('Not your company'); co.cartel = !!c.b.on; if (!c.b.on) { co.value = r1(num(co.value) * .85); nof(c.db, co.nation).morale = clamp(num(nof(c.db, co.nation).morale) + 2, 0, 100); addNews(c.db, 'order', `The government of ${nm(c.db, co.nation)} breaks up the ${co.name} monopoly. Prices fall.`, co.nation, c.g) } return ok({ cartel: co.cartel }) },
  coLevy(c) { const co = myCo(c, c.b.company); if (!co) return E('Not your company'); const host = nof(c.db, co.nation), v = r1(num(co.value) * .1); co.value = r1(num(co.value) - v); host.treasury = r1(num(host.treasury) + v); co.strike = Math.max(num(co.strike), num(host.morale) < 70 ? 1 : 0); return ok({ levy: v }) },
  coPatron(c) { const co = myCo(c, c.b.company); if (!co) return E('Not your company'); const p = c.b.party ? c.db.parties.find(x => x.id === c.b.party && x.nation === co.nation) : null; if (c.b.party && !p) return E('No such party in that nation'); co.patron = p ? p.id : ''; return ok({ patron: co.patron }) },
  coNationalise(c) { const co = c.db.companies.find(x => x.id === c.b.company); if (!co || !(c.adm || co.nation === c.n.id)) return E('Not a company in your nation'); if (co.nationalised) return E('Already state-owned');
    const host = nof(c.db, co.nation), holders = Object.entries(co.stakes).filter(([, s]) => num(s) > 0); const owed = num(co.value) * holders.reduce((a, [, s]) => a + num(s), 0) / 100 * .8;
    if (c.b.compensate) { if (!spend(host, owed)) return E('Compensation of £' + Math.round(owed) + 'M is more than the treasury holds'); for (const [i, s] of holders) { const inv = nof(c.db, i); if (inv) inv.treasury = r1(num(inv.treasury) + num(co.value) * num(s) / 100 * .8) } }
    else for (const [i, s] of holders) { addRel(c.db, host.id, i, -(25 + num(s))); const inv = nof(c.db, i); if (inv) inv.standing = num(inv.standing, 100) }
    if (!c.b.compensate && holders.length) { host.standing = r1(clamp(num(host.standing, 100) - 5, 0, 100)) } co.stakes = {}; co.nationalised = true; co.cartel = false; co.patron = '';
    addNews(c.db, 'finance', `${host.name} NATIONALISES ${co.name}` + (holders.length ? (c.b.compensate ? ', paying foreign shareholders compensation.' : ' without compensation, outraging foreign shareholders!') : '.'), host.id, c.g); return ok({ owed: r1(owed) }) },
  buyShares(c) { const co = c.db.companies.find(x => x.id === c.b.company); if (!co || co.nation === c.n.id) return E('Pick a foreign company'); if (co.nationalised) return E('State-owned');
    const pct = clamp(Math.round(num(c.b.pct, 5)), 1, 49), have = num(co.stakes[c.n.id]), tot = Object.values(co.stakes).reduce((a, s) => a + num(s), 0); if (tot + pct > 49) return E('Foreigners may hold at most 49% of a company (' + (49 - tot) + '% left)');
    if (rel(c.db, c.n.id, co.nation) <= -50) return E('Relations are too poor for that nation to sell you shares'); const cost = r1(num(co.value) * pct / 100 * 1.15); if (!spend(c.n, cost)) return E('Shares cost £' + Math.round(cost) + 'M');
    const host = nof(c.db, co.nation); if (host) host.treasury = r1(num(host.treasury) + cost * .5); co.value = r1(num(co.value) + cost * .5); co.stakes[c.n.id] = have + pct; addRel(c.db, c.n.id, co.nation, 2); return ok({ cost, stake: co.stakes[c.n.id] }) },
  sellShares(c) { const co = c.db.companies.find(x => x.id === c.b.company); if (!co || !num(co.stakes[c.n.id])) return E('You hold no shares'); const v = r1(num(co.value) * num(co.stakes[c.n.id]) / 100 * .9); c.n.treasury = r1(num(c.n.treasury) + v); delete co.stakes[c.n.id]; return ok({ got: v }) },
  borrow(c) { const bank = c.db.companies.find(x => x.id === c.b.bank && x.kind === 'bank'); if (!bank || bank.nationalised) return E('Pick a private bank'); const amt = clamp(num(c.b.amount), 10, 5000), term = clamp(Math.round(num(c.b.term, 36)), 6, 120);
    if (rel(c.db, c.n.id, bank.nation) <= -50) return E('That bank will not lend to you: relations are too poor'); if (c.db.loans.some(l => l.nation === c.n.id && l.status === 'active' && l.bank === bank.id) && false) return E('x');
    const out = c.db.loans.filter(l => l.bank === bank.id && l.status === 'active').reduce((a, l) => a + l.principal, 0), cap = num(bank.value) * .5 - out; if (amt > cap) return E('That bank can lend at most £' + Math.max(0, Math.round(cap)) + 'M more');
    const gm = Math.max(1, num(c.n.gdp) * 100), mine = c.db.loans.filter(l => l.nation === c.n.id && l.status === 'active').reduce((a, l) => a + l.principal, 0); if ((mine + amt) / gm > .6) return E('Your debts would pass 60% of a year\'s GDP; no bank will lend');
    const rate = r1(4 + (mine + amt) / gm * 10 + (num(c.n.morale) < 60 ? 3 : 0) + (num(c.n.standing, 100) < 90 ? 2 : 0) + (bank.nation === c.n.id ? -1 : 0)); const l = { id: rid(), bank: bank.id, nation: c.n.id, principal: r1(amt), rate, left: term, term, status: 'active', t: Date.now() };
    c.db.loans.push(l); c.n.treasury = r1(num(c.n.treasury) + amt); return ok(l) },
  repay(c) { const l = c.db.loans.find(x => x.id === c.b.loan && x.status === 'active' && (c.adm || x.nation === c.n.id)); if (!l) return E('No such loan'); const n = nof(c.db, l.nation), a = Math.min(l.principal, clamp(num(c.b.amount, l.principal), 1, 1e6)); if (!spend(n, a)) return E('Not enough in the treasury');
    l.principal = r1(l.principal - a); const bank = c.db.companies.find(x => x.id === l.bank); if (bank) bank.value = r1(num(bank.value) + a * .02); if (l.principal <= .5) l.status = 'paid'; return ok({ left: l.principal }) },
  defaultLoan(c) { const n = c.adm && c.b.nation ? nof(c.db, c.b.nation) : c.n; if (!c.db.loans.some(l => l.nation === n.id && l.status === 'active')) return E('No loans to default on'); defaultLoans(c.db, n, c.g); return ok() },
  orgJoin(c) { const o = c.db.organisations.find(x => x.id === c.b.org); if (!o) return E('No such organisation'); if (memberIds(o).includes(c.n.id)) return E('Already a member'); if (o.nation && !c.adm && o.closed) return E('Membership is by invitation'); o.members.push(c.n.id); addNews(c.db, 'org', `${c.n.name} joins the ${o.name}.`, c.n.id, c.g); return ok() },
  orgLeave(c) { const o = c.db.organisations.find(x => x.id === c.b.org); if (!o || !memberIds(o).includes(c.n.id)) return E('Not a member'); o.members = o.members.filter(x => x !== c.n.id); addNews(c.db, 'org', `${c.n.name} leaves the ${o.name}.`, c.n.id, c.g); return ok() },
  orgKick(c) { const o = c.db.organisations.find(x => x.id === c.b.org); if (!o || !(c.adm || o.nation === c.n.id)) return E('Only the founder can do that'); if (c.b.nation === o.nation) return E('Cannot expel the founder'); o.members = o.members.filter(x => x !== c.b.nation); return ok() },
  orgDues(c) { const o = c.db.organisations.find(x => x.id === c.b.org); if (!o || !(c.adm || o.nation === c.n.id)) return E('Only the founder can set dues'); o.dues = clamp(num(c.b.dues), 0, 50); return ok({ dues: o.dues }) },
  orgDonate(c) { const o = c.db.organisations.find(x => x.id === c.b.org); if (!o || !memberIds(o).includes(c.n.id)) return E('Not a member'); const a = clamp(num(c.b.amount), 1, 2000); if (!spend(c.n, a)) return E('Not enough in the treasury'); o.funds = r1(num(o.funds) + a); return ok({ funds: o.funds }) },
  voteOpen(c) { const o = c.db.organisations.find(x => x.id === c.b.org); if (!o || !memberIds(o).includes(c.n.id)) return E('Only members can table a motion'); const type = c.b.type; if (!VOTE_TYPES[type]) return E('Unknown motion'); const k = okind(o);
    if (c.db.votes.some(v => v.org === o.id && v.status === 'open' && v.type === type && v.target === (c.b.target || ''))) return E('That motion is already before the members');
    if (type === 'armscap' && k !== 'arms') return E('Only an arms conference can cap battleships'); if (type === 'arbitrate' && k !== 'arbitration') return E('Only an arbitration court can rule on borders');
    const v = { id: rid(), org: o.id, type, target: String(c.b.target || ''), other: String(c.b.other || ''), value: num(c.b.value), favour: c.b.favour === 'other' ? 'other' : 'target', by: c.n.id, open: c.month, closes: c.month + 6, yes: [c.n.id], no: [], status: 'open' };
    if (['sanction', 'expel', 'lift'].includes(type)) { if (!nof(c.db, v.target)) return E('Pick a target nation'); if (v.target === c.n.id) return E('Not against yourself'); if (type === 'sanction' && c.db.sanctions.some(s => s.status === 'active' && s.target === v.target)) return E('Already under embargo') }
    if (type === 'arbitrate') { if (!nof(c.db, v.target) || !nof(c.db, v.other) || v.target === v.other) return E('Name the two nations in dispute'); if (!(v.target === c.n.id || v.other === c.n.id || c.adm)) return E('Only a party to the dispute can bring it') ; v.yes = [] }
    if (type === 'armscap' && !(v.value >= 0 && v.value <= 40)) return E('Cap between 0 and 40');
    if (v.yes.includes(v.target) || v.yes.includes(v.other)) v.yes = v.yes.filter(x => x !== v.target && x !== v.other);
    c.db.votes.push(v); addNews(c.db, 'org', `${c.n.name} tables a motion in the ${o.name}: ${VOTE_TYPES[type].toLowerCase()}${v.target ? ' (' + nm(c.db, v.target) + ')' : ''}.`, c.n.id, c.g); return ok(v) },
  voteCast(c) { const v = c.db.votes.find(x => x.id === c.b.vote && x.status === 'open'); if (!v) return E('No such open vote'); const o = c.db.organisations.find(x => x.id === v.org); if (!o || !memberIds(o).includes(c.n.id)) return E('Not a member'); if ([v.target, v.other].includes(c.n.id)) return E('You are a party to this motion and cannot vote on it');
    v.yes = v.yes.filter(x => x !== c.n.id); v.no = v.no.filter(x => x !== c.n.id); (c.b.yes ? v.yes : v.no).push(c.n.id); return ok(v) },
  propaganda(c) { const a = clamp(num(c.b.amount), 5, 1000), n = c.n; if (!spend(n, a)) return E('Not enough in the treasury'); const b = Math.min(8, a / gmonth(n) * 40); n.morale = clamp(num(n.morale) + b, 0, 100);
    const S = n.sim.w; S.prop = S.prop || []; S.prop.push({ b: r1(b), at: c.month + 6 }); const ex = clamp(.12 * (num(n.press, 50) / 100) + .1 + .02 * (S.prop.length - 1), .05, .6);
    if (c.rnd() < ex) { n.morale = clamp(num(n.morale) - b * 1.8, 0, 100); n.press = clamp(num(n.press, 50) - 3, 0, 100); addNews(c.db, 'scandal', `PROPAGANDA EXPOSED: the press uncovers a paid campaign by the government of ${n.name}. Public trust collapses.`, n.id, c.g); return ok({ exposed: true, boost: r1(b) }) } return ok({ boost: r1(b) }) },
  setPress(c) { const v = clamp(Math.round(num(c.b.value, 50)), 0, 100); c.n.press = v; return ok({ press: v }) },
  franchise(c) { const d = clamp(Math.round(num(c.b.delta, 10)), -20, 20), n = c.n, was = num(n.franchise, 30), nv = clamp(was + d, 0, 100); if (nv === was) return E('No change'); n.franchise = nv;
    const ps = c.db.parties.filter(p => p.nation === n.id), gv = ps.filter(p => p.inGovernment), op = ps.filter(p => !p.inGovernment); if (d > 0) { n.morale = clamp(num(n.morale) + d * .35, 0, 100); if (gv.length && op.length) shift(ps, gv, op, d * .3) } else { n.morale = clamp(num(n.morale) + d * .5, 0, 100); if (gv.length && op.length) shift(ps, op, gv, -d * .3) }
    addNews(c.db, 'politics', `${n.name} ${d > 0 ? 'extends' : 'restricts'} the vote: ${nv}% of adults may now cast a ballot.`, n.id, c.g); return ok({ franchise: nv }) },
  partyFund(c) { const p = c.db.parties.find(x => x.id === c.b.party && (c.adm || x.nation === c.n.id)); if (!p) return E('Not your party'); const n = nof(c.db, p.nation), a = clamp(num(c.b.amount), 1, 500); if (!spend(n, a)) return E('Not enough in the treasury'); p.funds = r1(num(p.funds) + a * .5); return ok({ funds: p.funds }) },
  concede(c) { const r = c.db.rebellions.find(x => x.id === c.b.rebellion && x.status === 'Active' && (c.adm || x.nation === c.n.id)); if (!r) return E('No such active rebellion'); const n = nof(c.db, r.nation), k = c.b.kind;
    if (k === 'tax') { n.taxRate = clamp(num(n.taxRate) - 10, 0, 100); r.strength = r1(Math.max(0, r.strength - 25)); n.morale = clamp(num(n.morale) + 3, 0, 100) }
    else if (k === 'autonomy') { if (!spend(n, num(n.treasury) > 0 ? num(n.treasury) * .05 : 0)) return E('?'); n.industry = r2(Math.max(0, num(n.industry) - 2)); r.strength = r1(Math.max(0, r.strength - 35)); n.standing = r1(clamp(num(n.standing, 100) - 3, 0, 100)) } else return E('Choose tax or autonomy');
    if (r.strength <= 2) { r.status = 'Quelled'; addNews(c.db, 'order', `The government of ${n.name} concedes to the ${r.name}; the rebels lay down their arms.`, n.id, c.g) } else addNews(c.db, 'order', `${n.name} offers the ${r.name} ${k === 'tax' ? 'tax cuts' : 'regional autonomy'}.`, n.id, c.g); return ok({ strength: r.strength }) },
  offensive(c) { const r = c.db.rebellions.find(x => x.id === c.b.rebellion && x.status === 'Active' && (c.adm || x.nation === c.n.id)); if (!r) return E('No such active rebellion'); const n = nof(c.db, r.nation); if (!spend(n, gmonth(n) * .3)) return E('Not enough in the treasury');
    const m = n.military, army = (num(m['Line infantry divisions']) + .25 * num(m['Field artillery batteries'])) * .6 * 1.2, cut = army * .45 / Math.max(.5, num(r.terrain, 1)); r.strength = r1(Math.max(0, r.strength - cut)); for (const k of ['Line infantry divisions']) if (k in m) m[k] = r2(num(m[k]) * .97); return ok({ strength: r.strength }) },
  fundRebels(c) { const r = c.db.rebellions.find(x => x.id === c.b.rebellion && x.status === 'Active'); if (!r) return E('No such active rebellion'); if (r.nation === c.n.id) return E('Not in your own nation'); const a = clamp(num(c.b.amount, 50), 10, 500); if (!spend(c.n, a)) return E('Not enough in the treasury');
    r.funds = r1(num(r.funds) + a); r.sponsor = c.n.id; r.strength = r1(clamp(r.strength + a / 20, 0, 100)); const t = nof(c.db, r.nation), p = clamp(.12 + .03 * num(t && t.spies) - .02 * num(c.n.spies), .05, .6);
    if (c.rnd() < p) { addRel(c.db, c.n.id, r.nation, -35); addNews(c.db, 'incident', `INCIDENT: ${c.n.name} is caught funding the ${r.name} in ${nm(c.db, r.nation)}. Diplomats are recalled.`, r.nation, c.g); return ok({ exposed: true }) } return ok({ exposed: false }) },
  recruit(c) { const n = clamp(Math.round(num(c.b.n, 1)), 1, 5), cap = 8 + (c.n.tech || []).includes('radio') * 2, have = num(c.n.spies); if (have + n > cap) return E('Your service can run at most ' + cap + ' agents'); if (!spend(c.n, 50 * n)) return E('Agents cost £50M each'); c.n.spies = have + n; return ok({ spies: c.n.spies }) },
  intel(c) { const t = nof(c.db, c.b.target); if (!t || t.id === c.n.id) return E('Pick a rival nation'); if (num(c.n.spies) < 1) return E('You have no agents. Recruit some first'); if (!spend(c.n, 40)) return E('An intelligence operation costs £40M');
    const p = clamp(.55 + .05 * num(c.n.spies) - .06 * num(t.spies), .2, .9); if (c.rnd() > p) { if (c.rnd() < .6) { caught(c, t.id); return ok({ caught: true }) } return ok({ found: 0 }) }
    const A = c.A, i = A.idx[t.id], deps = c.db.deposits.filter(d => A.own[d.c] === i), known = new Set(c.db.intel.filter(x => x.by === c.n.id && x.target === t.id).map(x => x.type + ':' + x.dep)); const fresh = deps.filter(d => !known.has(geo.RES[d.t].n + ':' + d.id)); const out = [];
    for (let k = 0; k < 1 + Math.floor(num(c.n.spies) / 3) && fresh.length; k++) { const d = fresh.splice(Math.floor(c.rnd() * fresh.length), 1)[0], at = geo.pctOfCell(d.c), rad = 7 + c.rnd() * 4, ang = c.rnd() * 6.283, off = rad * .6 * c.rnd();
      const rec = { id: rid(), by: c.n.id, target: t.id, g: c.g, type: geo.RES[d.t].n, dep: d.id, cx: r1(clamp(at.x + Math.cos(ang) * off, 0, 100)), cy: r1(clamp(at.y + Math.sin(ang) * off * .8, 0, 100)), rad: r1(rad), rich: d.r >= 66 ? 'rich' : d.r >= 33 ? 'fair' : 'poor' }; c.db.intel.push(rec); out.push(rec) }
    c.db.intel = c.db.intel.slice(-600); return ok({ found: out.length, reports: out }) },
  sabotage(c) { const t = nof(c.db, c.b.target); if (!t || t.id === c.n.id) return E('Pick a rival nation'); if (num(c.n.spies) < 1) return E('You have no agents'); if (!spend(c.n, 70)) return E('Sabotage costs £70M');
    if (c.rnd() > clamp(.45 + .05 * num(c.n.spies) - .06 * num(t.spies), .15, .8)) { if (c.rnd() < .65) { caught(c, t.id); return ok({ caught: true }) } return ok({ failed: true }) }
    t.sim.mods.push({ k: 'gdp', v: -.012, left: 3 }); addNews(c.db, 'incident', `Mysterious fires and accidents cripple industry in ${t.name}.`, t.id, c.g); return ok({ done: true }) },
  foment(c) { const t = nof(c.db, c.b.target); if (!t || t.id === c.n.id) return E('Pick a rival nation'); if (num(c.n.spies) < 2) return E('You need at least 2 agents'); if (!spend(c.n, 90)) return E('Fomenting rebellion costs £90M');
    if (c.rnd() > clamp(.4 + .05 * num(c.n.spies) - .06 * num(t.spies), .15, .75)) { if (c.rnd() < .7) { caught(c, t.id, true); return ok({ caught: true }) } return ok({ failed: true }) }
    let r = c.db.rebellions.find(x => x.nation === t.id && x.status === 'Active');
    if (!r) { const A = c.A, i = A.idx[t.id]; const cand = []; for (let k = 0; k < geo.N; k++) if (A.own[k] === i && A.zone[k] === 1 && 'mMrw'.includes(geo.ch(k))) cand.push(k); const reg = cand.length ? cand[Math.floor(c.rnd() * cand.length)] : null; r = { id: rid(), name: `${t.name} Separatists`, nation: t.id, ideology: 'Nationalism', leader: 'Local committee', strength: 8, status: 'Active', kind: 'separatist', region: reg, funds: 0, sponsor: c.n.id }; c.db.rebellions.push(r) }
    r.strength = r1(clamp(r.strength + 12, 0, 100)); r.sponsor = c.n.id; return ok({ done: true }) },
  claim(c) { const n = c.n, A = c.A; if (num(n.research) < 15) return E('You need 15 research to mount colonial expeditions'); if (fleetOf(n) < 3) return E('You need a navy to carry settlers (fleet strength 3+)');
    const cell = geo.cellOfPct(+c.b.x, +c.b.y); if (!geo.isLand(cell) || geo.grid[cell] === 108 || A.own[cell] >= 0) return E('That spot is not free land'); const want = clamp(Math.round(num(c.b.cells, 12)), 4, 40);
    const seen = new Set([cell]), q = [cell]; for (let k = 0; k < q.length && q.length < want; k++) for (const m of geo.nbrs(q[k])) if (!seen.has(m) && geo.isLand(m) && geo.grid[m] !== 108 && A.own[m] < 0) { seen.add(m); q.push(m) }
    const real = Math.min(want, q.length), harsh = q.slice(0, real).reduce((a, x) => a + ('pi'.includes(geo.ch(x)) ? 1.6 : 'dt'.includes(geo.ch(x)) ? 1.2 : 1), 0) / real, cost = r1(real * 8 * harsh * (1 + .15 * c.db.colonies.filter(x => x.nation === n.id).length));
    if (real < 4) return E('That island is too small to settle'); if (!spend(n, cost)) return E('Settling ' + real + ' cells costs £' + Math.round(cost) + 'M');
    const col = { id: rid(), nation: n.id, name: String(c.b.name || 'New Colony').slice(0, 50), cell, cells: real, t: Date.now(), x: geo.pctOfCell(cell).x, y: geo.pctOfCell(cell).y }; c.db.colonies.push(col); n.land = r1(num(n.land) + real * geo.KKM2_PER_CELL);
    addNews(c.db, 'colony', `${n.name} plants a colony, ${col.name}, claiming ${Math.round(real * geo.KKM2_PER_CELL * 1000)} km² of unclaimed land.`, n.id, c.g); return ok(col) },
  blockade(c) { const t = nof(c.db, c.b.target); if (!t || t.id === c.n.id) return E('Pick a nation'); if (c.db.blockades.some(b => b.status === 'active' && b.by === c.n.id && b.target === t.id)) return E('Already blockading them'); if (fleetOf(c.n) < 6) return E('A blockade needs a fleet of strength 6+ (battleship 3, cruiser 1.5, destroyer 0.7)');
    if (!(hasWar(c.db, c.n.id, t.id) || rel(c.db, c.n.id, t.id) <= -40)) return E('You may only blockade a nation you are at war with, or whose relations are -40 or worse'); const st = c.A.stats[t.id]; if (!st || st.coastal <= 0) return E('That nation has no coast');
    const sh = c.db.organisations.find(o => okind(o) === 'shipping' && memberIds(o).includes(t.id) && memberIds(o).includes(c.n.id)); if (sh) return E('Fellow members of the ' + sh.name + ' may not blockade each other');
    const b = { id: rid(), by: c.n.id, target: t.id, since: c.month, status: 'active' }; c.db.blockades.push(b); if (!hasWar(c.db, c.n.id, t.id)) { c.n.standing = r1(clamp(num(c.n.standing, 100) - 8, 0, 100)); addRel(c.db, c.n.id, t.id, -15) }
    addNews(c.db, 'war', `${c.n.name} declares a BLOCKADE of ${t.name}'s coast. Merchant ships turn back.`, t.id, c.g); return ok(b) },
  liftBlockade(c) { const b = c.db.blockades.find(x => x.id === c.b.id && x.status === 'active' && (c.adm || x.by === c.n.id)); if (!b) return E('No such blockade'); b.status = 'lifted'; addNews(c.db, 'war', `${nm(c.db, b.by)} lifts its blockade of ${nm(c.db, b.target)}.`, b.target, c.g); return ok() },
  decide(c) { const d = c.db.decisions.find(x => x.id === c.b.decision && x.status === 'open' && (c.adm || x.nation === c.n.id)); if (!d) return E('No such open decision'); if (!d.opts.some(o => o.id === c.b.option)) return E('Pick one of the options');
    const n = nof(c.db, d.nation); if (!n) return E('Nation gone'); const t = DEC.find(x => x.k === d.kind), o = t && t.opts.find(x => x.id === c.b.option); if (o) { const cost = o.e.reduce((a, e) => a + (e.tr && e.tr < 0 ? -e.tr * gmonth(n) : 0), 0); if (cost && num(n.treasury) < cost * .5 - 50) return E('The treasury cannot afford that') }
    resolveDecision(c.db, n, d, c.b.option, c.month, c.g, false); return ok() },
  research(c) { const t = TECHBY[c.b.tech]; if (!t) return E('Unknown technology'); if ((c.n.tech || []).includes(t.id)) return E('Already known'); if (num(c.n.research) < t.res) return E('Needs ' + t.res + ' research'); if (t.req && !(c.n.tech || []).includes(t.req)) return E('Needs ' + TECHBY[t.req].name + ' first');
    if (!spend(c.n, t.cost)) return E('Costs £' + t.cost + 'M'); c.n.tech = [...(c.n.tech || []), t.id]; addNews(c.db, 'tech', `${c.n.name} masters ${t.name}.`, c.n.id, c.g); return ok({ tech: t.id }) },
  improve(c) { const o = nof(c.db, c.b.to); if (!o || o.id === c.n.id) return E('Pick another nation'); if (!spend(c.n, 20)) return E('A diplomatic mission costs £20M'); addRel(c.db, c.n.id, o.id, 10); return ok({ relations: rel(c.db, c.n.id, o.id) }) },
  scrap(c) { const k = String(c.b.unit || ''), q = clamp(Math.floor(num(c.b.qty, 1)), 1, 100), have = num(c.n.military[k]); if (!k || have <= 0) return E('You have none'); const n = Math.min(q, have); c.n.military[k] = r2(have - n); c.n.power = r2(Math.max(0, num(c.n.power) - n * (k === 'Battleships' ? 3.5 : k === 'Dreadnoughts' ? 8 : .5))); const back = { Battleships: 100, Dreadnoughts: 200, Cruisers: 30, Destroyers: 15, Submarines: 20 }[k] || 5; c.n.treasury = r1(num(c.n.treasury) + back * n); return ok({ scrapped: n, got: back * n }) }
};

// ---------------- summary for the client ----------------
function summary(db, n, ctx, A) { const w = (ctx.w || {})[n.id] || WZ, loans = db.loans.filter(l => l.nation === n.id && l.status === 'active');
  return { prestige: n.sim.prestige || 0, debt: r1(loans.reduce((a, l) => a + l.principal, 0)), debtRatio: r3(w.debt), loanCost: r1(w.up.loans), cartel: r3(w.cartel || 0), strikes: w.strikes || 0, disc: { ship: r3(w.disc.ship), arms: r3(w.disc.arms), rail: r3(w.disc.rail), cartel: r3(w.disc.cartel) }, mine: r3(w.mine), tm: r3(w.tm), blk: r3(w.blk), taxCap: w.taxCap, govShare: w.govShare == null ? null : w.govShare, infl: w.infl, nextElection: n.sim.w && isFinite(+n.sim.w.lastElection) ? n.sim.w.lastElection + 48 : null, weak: num(n.sim.w && n.sim.w.weak), tech: n.tech || [] } }

module.exports = { CK, TECH, VOTE_TYPES, OTEXT, OKINDS, okind, kindOfText, ensureW, build, post, ACT, summary, rel, rkey, addRel, fleetOf, blockCut, coProfit, prestige, WZ, secede, DEC, memberIds, hasWar, applyEff, defaultLoans };

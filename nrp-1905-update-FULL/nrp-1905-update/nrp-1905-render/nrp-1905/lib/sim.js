// Game simulation.  One step = one in-game month.  All formulas live here so the server, the forecast panel and the tests agree.
const geo = require('./geo');
const { RES, RESKEYS, TER } = geo;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const num = (v, d = 0) => isFinite(+v) && v !== '' && v !== null ? +v : d;
const r1 = v => Math.round(v * 10) / 10, r2 = v => Math.round(v * 100) / 100, r3 = v => Math.round(v * 1000) / 1000;
const rid = () => require('crypto').randomBytes(4).toString('hex');

const START = Date.UTC(1905, 0, 1), YEAR_MS = 365.25 * 864e5, MONTH_MS = YEAR_MS / 12;
// in-game clock (1 in-game year = daysPerYear real days)
const gd = (s, t = Date.now()) => s.startGame + (t - s.startReal) / (s.daysPerYear * 864e5) * YEAR_MS;
const realAt = (s, g) => s.startReal + (g - s.startGame) / YEAR_MS * s.daysPerYear * 864e5;
const monthOf = (s, t = Date.now()) => Math.floor((gd(s, t) - START) / MONTH_MS);
const monthStart = m => START + m * MONTH_MS;

// Doctrines: Stability shifts morale and tax tolerance; the other boosts are percentages.
const IDEO = {
  'Absolute Monarchism': { Stability: 8, 'Army morale': 5, 'Trade income': -5 },
  'Constitutional Monarchism': { Stability: 5, 'Trade income': 5, 'Army morale': 3 },
  'Liberal Republicanism': { 'Trade income': 10, 'Research speed': 5, 'Army morale': -3 },
  'Socialism': { Industry: 10, Manpower: 5, Stability: -3 },
  'Imperialism': { Manpower: 10, 'Army morale': 8, 'Trade income': -4 },
  'Agrarianism': { Grain: 10, Stability: 5, Industry: -5 },
  'Nationalism': { 'Army morale': 10, Manpower: 5, 'Research speed': -5 }
};
const UPKEEP = { 'Line infantry divisions': .25, 'Field artillery batteries': .03, Battleships: .8, Cruisers: .35, Destroyers: .15, Submarines: .2, Dreadnoughts: 1.5, 'Machine-gun companies': .05, 'Aeroplane squadrons': .2 };
const GRAIN_PER_M = 1000; // grain units eaten per million people per month
const MORALE = { ideal: 90, unrest: 60, uprising: 40 };

// ---------------- tax curve ----------------
// Up to a threshold T0 everyone pays; beyond it evasion, flight of capital and corruption eat the take faster and faster.
const laffer = (t, T0) => t <= T0 ? 1 : Math.max(.02, 1 - .97 * Math.pow((t - T0) / (100 - T0), 1.5));
const peakTax = T0 => { let best = 0, bt = 0; for (let t = 0; t <= 100; t++) { const v = t * laffer(t, T0); if (v > best) { best = v; bt = t } } return { t: bt, take: best } };
// efficiency of the economy and state at a given morale
const eff = m => m >= 90 ? 1.05 : m >= 60 ? .9 + .15 * (m - 60) / 30 : m >= 40 ? .65 + .25 * (m - 40) / 20 : .4 + .25 * m / 40;

// ---------------- defaults / migration of a nation ----------------
const DEF = { taxRate: 30, morale: 78, welfare: 0, agri: 0, survey: 30, press: 50, franchise: 30, standing: 100, spies: 0 };
const EXTRA_RES = ['Steel', 'Grain', 'Timber'];
function ensure(n) {
  for (const k in DEF) if (!isFinite(+n[k]) || n[k] === '') n[k] = DEF[k];
  n.taxRate = clamp(+n.taxRate, 0, 100); n.morale = clamp(+n.morale, 0, 100);
  if (!isFinite(+n.infrastructure) || n.infrastructure === '') n.infrastructure = Math.round(num(n.industry, 20) * .6);
  if (!isFinite(+n.treasury) || n.treasury === '') n.treasury = Math.round(num(n.gdp, 30) * 100 / 12 * .3 * 1.5);
  n.resources = n.resources && typeof n.resources === 'object' ? n.resources : {};
  for (const k of RESKEYS) if (!(RES[k].n in n.resources)) n.resources[RES[k].n] = 0;
  for (const k of EXTRA_RES) if (!(k in n.resources)) n.resources[k] = 0;
  n.military = n.military && typeof n.military === 'object' ? n.military : {};
  n.sim = n.sim && typeof n.sim === 'object' ? n.sim : {};
  n.sim.mods = Array.isArray(n.sim.mods) ? n.sim.mods : []; n.sim.w = n.sim.w || {}; n.tech = Array.isArray(n.tech) ? n.tech : [];
  return n;
}

// ---------------- context: everything a nation's numbers depend on besides itself ----------------
function makeCtx(db, A) {
  const dep = {}, war = {}, trade = {}, ally = {};
  for (const d of db.deposits || []) { const i = A.own[d.c]; if (i < 0) continue; const id = A.list[i].id; (dep[id] || (dep[id] = [])).push({ t: d.t, r: d.r, c: d.c, sea: geo.isWater(d.c) }) }
  for (const w of db.wars || []) if (/^active/i.test(w.status)) for (const id of [w.nation, w.opponent]) { const o = war[id] || (war[id] = { n: 0, i: 0 }); o.n++; o.i += clamp(num(w.intensity, 3), 1, 10) }
  for (const t of db.treaties || []) if (/^active/i.test(t.status)) for (const id of [t.nation, t.partner]) {
    if (/trade/i.test(t.kind)) trade[id] = (trade[id] || 0) + 1;
    if (/alliance|defen[cs]e|pact/i.test(t.kind)) ally[id] = (ally[id] || 0) + 1 }
  const pc = db.nations.map(n => num(n.gdp) / Math.max(.01, num(n.pop, 1))).sort((a, b) => a - b);
  const median = pc.length ? pc[pc.length >> 1] : 1;
  return { geo: A.stats, dep, war, trade, ally, median: median || 1, w: require('./world').build(db, A) };
}
const ZG = { cells: 0, coast: 0, sea: 0, frac: {}, coastal: 0, fert: .5, cold: .2, heat: .2, dis: .3, wood: .3, harsh: .25, dominant: [] };
const modsOf = n => { const m = { food: 1, death: 0, gdp: 0 }; for (const x of n.sim.mods || []) { if (x.k === 'food') m.food *= x.v; else m[x.k] = (m[x.k] || 0) + x.v } return m };

// ---------------- the big formula ----------------
function calc(n, ctx, taxOverride) {
  const tax = clamp(num(taxOverride, n.taxRate), 0, 100);
  const g = ctx.geo[n.id] || ZG, I = IDEO[n.ideology] || {}, M = modsOf(n), Wn = (ctx.w && ctx.w[n.id]) || require('./world').WZ;
  const pop = Math.max(.01, num(n.pop, 1)), infra = num(n.infrastructure), res = num(n.research), ind = num(n.industry), morale = num(n.morale, 70), wel = num(n.welfare);
  const war = ctx.war[n.id] || { n: 0, i: 0 }, gdp = num(n.gdp);
  // --- resources mined from the hidden deposits inside the nation's land and waters
  const surveyF = .3 + .7 * clamp(num(n.survey), 0, 100) / 100;
  const q = Math.max(.25, .35 + .011 * ind + .006 * res + .004 * infra) * (1 + num(I.Industry) / 100) * surveyF * eff(morale) * (1 + Wn.mine);
  const out = {}; let resRev = 0;
  for (const d of ctx.dep[n.id] || []) { const R = RES[d.t]; if (res < (d.sea ? R.min + 15 : R.min)) continue;
    let cf = .7; if (!d.sea) { const T = TER[geo.ch(d.c)]; cf = (1 - .55 * T.hard) * (1 - .2 * T.cold) * (1 - .1 * T.heat) }
    const u = R.y * d.r / 100 * cf * q * (Wn.outMul[R.n] || 1); out[R.n] = (out[R.n] || 0) + u; resRev += u * R.p }
  resRev *= .2; // state's royalty share
  // --- people and food
  const fertEff = clamp(g.fert * (1 + .03 * num(n.agri)) * Wn.foodMul, 0, 1.3);
  const dens = (60 + .5 * res + .35 * infra) * (1 + num(I.Grain) / 100);
  const K = Math.max(.05, num(n.land) * 1000 * (.35 + .65 * fertEff) * dens / 1e6 + (out.Fish || 0) / 400);
  const supply = K * M.food, ratio = supply / pop;
  const stock = num(n.resources.Grain), shortfall = Math.max(0, pop - supply) * GRAIN_PER_M;
  const famine = shortfall > stock ? clamp((shortfall - stock) / (pop * GRAIN_PER_M), 0, 1) : 0, famDeath = famine * (Wn.relief ? .5 : 1);
  const load = pop / K;
  // --- taxation
  const T0 = 28 + .12 * infra + .08 * res + num(I.Stability) * .3 + wel * .1, comp = laffer(tax, T0);
  const collect = .7 + .3 * clamp((morale - 40) / 50, 0, 1), admin = .72 + .004 * infra + .002 * res;
  const tradeF = 1 + clamp(ctx.trade[n.id] || 0, 0, 3) * .03 + num(I['Trade income']) / 100 * .5;
  const gdpMonth = gdp * 100 / 12;
  const taxInc = gdpMonth * tax / 100 * comp * collect * admin * tradeF * Wn.tb * Wn.tm;
  const income = taxInc + resRev + Wn.inc.co + Wn.inc.div;
  let mil = 0; for (const k in n.military) mil += num(n.military[k]) * (k in UPKEEP ? UPKEEP[k] : .1);
  const tr = num(n.treasury);
  const up = { military: mil, infra: .08 * infra, welfare: .6 * wel, war: war.i * (.5 + gdpMonth * .004), interest: tr < 0 ? -tr * .01 : 0, admin: .03 * taxInc, loans: Wn.up.loans, dues: Wn.up.dues, fleet: Wn.up.fleet, colonies: Wn.up.colonies };
  up.total = Object.values(up).reduce((a, b) => a + b, 0);
  const net = income - up.total;
  // --- morale: a target the real morale drifts towards.  Taxes are the big lever.
  const stabilityBonus = num(I.Stability) * .5;
  const parts = {
    base: 96,
    tax: -75 * Math.pow(tax / 100, 1.25) * (1 - num(I.Stability) / 200),
    climate: -(9 * g.harsh + 6 * g.dis * (1 - clamp(infra / 150, 0, .6))),
    prosperity: 6 * Math.tanh((gdp / pop / ctx.median - 1) * 2),
    famine: -35 * famine, war: -Math.min(12, 4 * war.n),
    debt: tr < 0 ? -Math.min(15, 4 + (-tr) / (income + 1) * 6) : 0,
    welfare: .45 * wel, doctrine: stabilityBonus, alliances: Math.min(3, (ctx.ally[n.id] || 0) * 1.5)
  };
  for (const k in Wn.mo) parts[k] = Wn.mo[k];
  if (Wn.blk) parts.blockade = -6 * Wn.blk;
  const target = clamp(Object.values(parts).reduce((a, b) => a + b, 0), 0, 100);
  // --- population growth per year
  const births = .04 * (1 - .25 * g.harsh) * (1 + num(I.Manpower) / 100 * .2);
  const deaths = .024 + .016 * g.dis * (1 - clamp(infra / 140, 0, .7)) * Wn.deathMul + .06 * famDeath + M.death + .0015 * war.i;
  const emig = .015 * clamp((60 - morale) / 60, 0, 1);
  let popRate = births - deaths - emig;
  if (popRate > 0) popRate *= clamp(1.3 - load, 0, 1);
  if (load > 1) popRate -= .04 * (load - 1);
  // --- economic growth per year
  let gdpRate = (.006 + .0002 * res + .0002 * ind + .0002 * infra) * (.85 + .3 * (1 - g.harsh));
  const gp = { base: gdpRate, people: .6 * popRate, tax: -.07 * Math.pow(Math.max(0, tax - 25) / 75, 1.3),
    unrest: morale < 60 ? -.03 * (60 - morale) / 60 - (morale < 40 ? .03 : 0) : (morale >= 90 ? .008 : 0),
    war: -.012 * war.n, famine: -.05 * famine, debt: tr < 0 ? -.01 : 0, resources: gdp > 0 ? resRev * 12 / (gdp * 100) * .1 : 0, events: M.gdp || 0, firms: Wn.gdp, blockade: -.02 * Wn.blk };
  gdpRate = clamp(Object.values(gp).reduce((a, b) => a + b, 0), -.2, .09);
  const peak = peakTax(T0);
  return { tax, T0, comp, peak, income: { tax: taxInc, res: resRev, co: Wn.inc.co, div: Wn.inc.div, total: income }, up, net, morale: { target, parts, eff: eff(morale) }, K, load, ratio, famine, popRate, gdpRate, gp, out, war: war.n };
}

// ---------------- forecast / curve for the tax panel ----------------
const compact = c => ({ tax: c.tax, T0: r1(c.T0), comp: r3(c.comp), peak: c.peak, income: { tax: r1(c.income.tax), res: r1(c.income.res), co: r1(c.income.co || 0), div: r1(c.income.div || 0), total: r1(c.income.total) }, upkeep: Object.fromEntries(Object.entries(c.up).map(([k, v]) => [k, r1(v)])), net: r1(c.net),
  morale: { target: r1(c.morale.target), parts: Object.fromEntries(Object.entries(c.morale.parts).map(([k, v]) => [k, r1(v)])), eff: r2(c.morale.eff) },
  K: r2(c.K), load: r2(c.load), foodRatio: r2(c.ratio), famine: r2(c.famine), popRate: r3(c.popRate), gdpRate: r3(c.gdpRate), out: Object.fromEntries(Object.entries(c.out).map(([k, v]) => [k, r1(v)])) });
const curve = (n, ctx) => { const o = []; for (let t = 0; t <= 100; t += 2) { const c = calc(n, ctx, t); o.push({ t, take: r1(c.income.tax), net: r1(c.net), morale: r1(c.morale.target), gdpRate: r3(c.gdpRate) }) } return o };

// ---------------- events ----------------
const EVENTS = [
  { k: 'drought', p: g => .010 + .06 * (g.frac.d || 0) + .03 * (g.frac.s || 0), mod: { k: 'food', v: .7 }, m: 3, morale: -3, txt: n => `Drought grips ${n}; the harvest withers.` },
  { k: 'flood', p: g => .006 + .05 * ((g.frac.w || 0) + (g.frac.r || 0)), mod: { k: 'food', v: .85 }, m: 2, morale: -2, txt: n => `Floods sweep ${n}, ruining crops and roads.` },
  { k: 'epidemic', p: (g, n) => (.005 + .035 * g.dis) * (1 - clamp(num(n.infrastructure) / 120, 0, .7)), mod: { k: 'death', v: .03 }, m: 3, morale: -4, txt: n => `Cholera breaks out in ${n}.` },
  { k: 'winter', p: g => .006 + .07 * g.cold * g.cold, mod: { k: 'food', v: .9 }, m: 2, morale: -2, txt: n => `A savage winter freezes ${n}.` },
  { k: 'harvest', p: g => .012 * g.fert, mod: { k: 'food', v: 1.15 }, m: 3, morale: 2, txt: n => `A bumper harvest cheers the farmers of ${n}.` },
  { k: 'boom', p: (g, n, ctx) => (ctx.dep[n.id] || []).length ? .008 : 0, mod: { k: 'gdp', v: .012 }, m: 3, morale: 1, txt: n => `A mining boom enriches ${n}.` }
];
const mulberry = s => () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 };
const hash = s => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0 };

// ---------------- news ----------------
function addNews(db, kind, text, nation, g) {
  db.news = db.news || []; db.news.push({ id: rid(), t: Date.now(), g: g ?? gd(db.settings), k: kind, nation: nation || null, text }); if (db.news.length > 300) db.news = db.news.slice(-300) }

// ---------------- one month for one nation ----------------
const LEADERS = ['Anselm Voss', 'Dorothea Marsh', 'Casimir Vale', 'Ilse Brandt', 'Gideon Rask', 'Yvette Moreau', 'Tobias Krane', 'Mirela Dragan'];
function revolt(db, n, vt, rnd, g) {
  const others = Object.keys(IDEO).filter(k => k !== n.ideology), old = n.ideology;
  n.ideology = others[Math.floor(rnd() * others.length)]; n.government = 'Revolutionary Republic'; n.ruler = 'Revolutionary Council';
  n.treasury = r1(num(n.treasury) * .5); n.industry = r1(num(n.industry) * .85); n.infrastructure = r1(num(n.infrastructure) * .9);
  n.pop = r3(num(n.pop) * .99); n.morale = 55; n.taxRate = Math.min(n.taxRate, 20);
  for (const k in n.military) n.military[k] = Math.round(num(n.military[k]) * .7 * 10) / 10;
  n.sim.since = null; n.sim.state = 'unrest'; n.sim.mods.push({ k: 'death', v: .004, left: 6 });
  const reb = (db.rebellions || []).find(r => r.auto && r.nation === n.id && r.status === 'Active'); if (reb) { reb.status = 'Victorious'; reb.strength = 100 }
  addNews(db, 'revolution', `REVOLUTION in ${n.name}! The ${old} regime has fallen and a ${n.ideology} ${n.government} has seized power.`, n.id, g);
}
function stepNation(db, n, ctx, month, vt, g) {
  const rnd = mulberry(hash(n.id + ':' + month)), S = n.sim;
  // a sudden tax rise stings at once; a cut brings a little relief
  const dt = n.taxRate - num(S.lastTax, n.taxRate); n.morale = clamp(n.morale - (dt > 0 ? .3 * dt : .1 * dt), 0, 100); S.lastTax = n.taxRate;
  const c = calc(n, ctx), geoS = ctx.geo[n.id] || ZG, Wn = (ctx.w && ctx.w[n.id]) || require('./world').WZ;
  n.treasury = r1(num(n.treasury) + c.net);
  const R = n.resources; for (const k in c.out) R[k] = r1(num(R[k]) + c.out[k]);
  // heavy industry turns iron and coal into steel; industry burns timber
  const steel = Math.min(num(n.industry) * 1.5, num(R.Iron) / 1.5, num(R.Coal)); if (steel > 0) { R.Iron = r1(R.Iron - 1.5 * steel); R.Coal = r1(R.Coal - steel); R.Steel = r1(num(R.Steel) + steel * Wn.steelMul) }
  R.Timber = r1(Math.max(0, num(R.Timber) + geoS.wood * geoS.cells * .3 * (.5 + num(n.infrastructure) / 100) - num(n.industry) * 1.2));
  // grain: surplus is stored (six months' reserve at most), shortfall eats the reserve
  const need = n.pop * GRAIN_PER_M, made = c.K * modsOf(n).food * GRAIN_PER_M;
  R.Grain = r1(clamp(num(R.Grain) + made - need, 0, need * 6));
  n.pop = Math.max(.01, r3(n.pop * (1 + c.popRate / 12)));
  n.gdp = Math.max(.1, r2(n.gdp * (1 + c.gdpRate / 12)));
  const I = IDEO[n.ideology] || {}, mf = c.morale.eff;
  n.research = r2(clamp(num(n.research) + (.12 + .004 * num(n.industry) + num(I['Research speed']) / 100 * .4) * (1 + Wn.rg) * mf / 12, 0, 100));
  n.industry = r2(clamp(num(n.industry) + .1 * (num(n.infrastructure) / 40) * Wn.indMul * mf / 12, 0, 100));
  n.infrastructure = r2(clamp(num(n.infrastructure) + (.04 + Wn.railG) / 12, 0, 100));
  n.welfare = r2(Math.max(0, num(n.welfare) * (1 - .002)));
  n.morale = r1(clamp(n.morale + (c.morale.target - n.morale) * .18, 0, 100));
  // war attrition
  const w = ctx.war[n.id]; if (w) { for (const k of ['Line infantry divisions', 'Field artillery batteries']) if (k in n.military) n.military[k] = Math.max(0, r2(num(n.military[k]) * (1 - .004 * w.i))); n.pop = Math.max(.01, r3(n.pop * (1 - .0002 * w.i))) }
  // deserters when the state is bankrupt or morale collapses
  if (n.treasury < -3 * Math.max(1, c.income.total) || n.morale < 40) for (const k in n.military) n.military[k] = Math.max(0, r2(num(n.military[k]) * (n.morale < 40 ? .985 : .98)));
  // disasters and windfalls, shaped by terrain and climate
  S.mods = S.mods.map(x => ({ ...x, left: x.left - 1 })).filter(x => x.left > 0);
  for (const e of EVENTS) if (rnd() < e.p(geoS, n, ctx)) { S.mods.push({ k: e.mod.k, v: e.mod.v, left: e.m, ev: e.k }); n.morale = clamp(n.morale + e.morale, 0, 100); addNews(db, e.k, e.txt(n.name), n.id, g) }
  // order of the realm
  const prev = S.state || 'ok', m = n.morale; let st = prev;
  if (prev === 'ok') st = m < MORALE.uprising ? 'uprising' : m < MORALE.unrest ? 'unrest' : 'ok';
  else if (prev === 'unrest') st = m >= 65 ? 'ok' : m < MORALE.uprising ? 'uprising' : 'unrest';
  else if (prev === 'uprising') st = m >= 45 ? 'unrest' : 'uprising';
  const hours = num(db.settings.revolutionHours, 48);
  if (st !== prev) {
    if (st === 'unrest' && prev === 'ok') addNews(db, 'unrest', `Strikes and unrest spread through ${n.name} as morale falls to ${Math.round(m)}.`, n.id, g);
    if (st === 'uprising') { S.since = vt; addNews(db, 'uprising', `UPRISING in ${n.name}! Rebels take to the streets. The government has ${hours} hours to restore order or face revolution.`, n.id, g);
      if (!(db.rebellions || []).some(r => r.auto && r.nation === n.id && r.status === 'Active')) (db.rebellions = db.rebellions || []).push({ id: rid(), name: `${n.name} Uprising`, nation: n.id, ideology: Object.keys(IDEO)[Math.floor(rnd() * 7)], leader: LEADERS[Math.floor(rnd() * LEADERS.length)], strength: 10, status: 'Active', auto: true, kind: 'uprising', funds: 0, sponsor: '' }) }
    if (prev === 'uprising' && st !== 'uprising') { S.since = null; addNews(db, 'order', `Order is restored in ${n.name}; the uprising has been quelled.`, n.id, g); const r = (db.rebellions || []).find(r => r.auto && r.nation === n.id && r.status === 'Active'); if (r) r.status = 'Quelled' }
    if (st === 'ok' && prev === 'unrest') addNews(db, 'order', `Calm returns to ${n.name}.`, n.id, g);
  }
  S.state = st;
  if (st === 'uprising') { const r = (db.rebellions || []).find(r => r.auto && r.nation === n.id && r.status === 'Active');     if (S.since && vt - S.since >= hours * 36e5) { revolt(db, n, vt, rnd, g); return } }
  S.c = compact(c); S.c.state = st;
}

// One in-game month for the whole world.
function step(db, month, vt, A) {
  const W = require('./world'); W.ensureW(db);
  const g = monthStart(month), ctx = makeCtx(db, A);
  for (const n of db.nations.slice()) { ensure(n); stepNation(db, n, ctx, month, vt, g);
    const h = (db.history[n.id] = db.history[n.id] || []); h.push([Math.round(g), n.gdp, n.pop, n.treasury, n.morale, n.industry, n.research, n.power, n.taxRate]); if (h.length > 240) h.splice(0, h.length - 240) }
  W.post(db, A, ctx, month, g, vt);
}
function advance(db, A, now = Date.now()) {
  const cur = monthOf(db.settings, now); let last = num(db.sim.last, cur), n = 0;
  if (cur < last) { db.sim.last = cur; return 0 }
  if (cur - last > 60) last = cur - 60;
  while (last < cur) { last++; step(db, last, Math.min(now, realAt(db.settings, monthStart(last))), A); n++ }
  db.sim.last = cur; return n;
}

// ---------------- shop ----------------
const SHOP = [
  { id: 'inf', cat: 'Military', name: 'Line infantry division', cost: 35, mil: { 'Line infantry divisions': 1 }, power: .5, disc: 'arms' },
  { id: 'art', cat: 'Military', name: 'Field artillery battery', cost: 10, mil: { 'Field artillery batteries': 1 }, power: .05, disc: 'arms' },
  { id: 'dd', cat: 'Military', name: 'Destroyer', cost: 55, mil: { Destroyers: 1 }, power: .4, disc: 'ship' },
  { id: 'cr', cat: 'Military', name: 'Cruiser', cost: 105, mil: { Cruisers: 1 }, power: 1, disc: 'ship' },
  { id: 'bb', cat: 'Military', name: 'Battleship', cost: 350, mil: { Battleships: 1 }, power: 3.5, disc: 'ship' },
  { id: 'sub', cat: 'Military', name: 'Submarine (needs Practical submarines)', cost: 75, mil: { Submarines: 1 }, power: .7, tech: 'subs', disc: 'ship' },
  { id: 'ind', cat: 'Economy', name: 'Factory district (+1 industry)', cost: 212, stat: 'industry', amt: 1, max: 100, scale: 80 },
  { id: 'res', cat: 'Economy', name: 'Research grant (+1 research)', cost: 175, stat: 'research', amt: 1, max: 100, scale: 80 },
  { id: 'rail', cat: 'Economy', name: 'Railways and roads (+1 infrastructure)', cost: 138, stat: 'infrastructure', amt: 1, max: 100, scale: 80, disc: 'rail' },
  { id: 'agri', cat: 'Economy', name: 'Drainage and irrigation (+1 farm level, +3% farmland yield)', cost: 125, stat: 'agri', amt: 1, max: 30 },
  { id: 'survey', cat: 'Economy', name: 'Geological survey (+10% of your land surveyed)', cost: 112, stat: 'survey', amt: 10, max: 100 },
  { id: 'wel', cat: 'Order', name: 'Social programme (+1 welfare, upkeep applies)', cost: 150, stat: 'welfare', amt: 1, max: 40 },
  { id: 'fest', cat: 'Order', name: 'Public festival (+5 morale now)', cost: 88, stat: 'morale', amt: 5, max: 100 },
  { id: 'troops', cat: 'Order', name: 'Send troops to restore order (+8 morale now, costs 1 infantry division)', cost: 50, stat: 'morale', amt: 8, max: 100, needs: { 'Line infantry divisions': 1 } },
  { id: 'mgun', cat: 'Military', name: 'Machine-gun company (needs Machine guns)', cost: 25, mil: { 'Machine-gun companies': 1 }, power: .25, tech: 'mgun', disc: 'arms' },
  { id: 'dn', cat: 'Military', name: 'Dreadnought (needs Dreadnought battleships)', cost: 700, mil: { Dreadnoughts: 1 }, power: 8, tech: 'dread', disc: 'ship' },
  { id: 'air', cat: 'Military', name: 'Aeroplane squadron (needs Aviation)', cost: 120, mil: { 'Aeroplane squadrons': 1 }, power: 1.5, tech: 'air', disc: 'arms' },
  { id: 'grain', cat: 'Supplies', name: 'Grain imports (+1000 grain)', cost: 25, res: { Grain: 1000 } }
];
const priceOf = (n, it, W) => { let m = 1; if (W) { if (it.disc) m -= num(W.disc[it.disc]); if (W.disc.cartel && ['ind', 'res', 'rail'].includes(it.id)) m += W.disc.cartel } return Math.ceil(it.cost * m * (it.scale ? 1 + num(n[it.stat]) / it.scale : 1)) };
function buy(n, id, qty, W) {
  const it = SHOP.find(s => s.id === id); if (!it) return { error: 'Unknown item' }; if (it.tech && !(n.tech || []).includes(it.tech)) return { error: 'Needs the technology: ' + it.name };
  qty = clamp(Math.floor(num(qty, 1)), 1, 25); ensure(n); let spent = 0, done = 0;
  for (let i = 0; i < qty; i++) {
    const cost = priceOf(n, it, W); if (n.treasury < cost) break;
    if (it.needs && Object.entries(it.needs).some(([k, v]) => num(n.military[k]) < v)) break;
    if (it.stat && n[it.stat] >= it.max) break;
    n.treasury = r1(n.treasury - cost); spent += cost; done++;
    if (it.stat) n[it.stat] = r2(Math.min(it.max, num(n[it.stat]) + it.amt));
    if (it.mil) for (const k in it.mil) n.military[k] = (num(n.military[k]) + it.mil[k]);
    if (it.needs) for (const k in it.needs) n.military[k] = num(n.military[k]) - it.needs[k];
    if (it.power) n.power = r2(num(n.power) + it.power);
    if (it.res) for (const k in it.res) n.resources[k] = r1(num(n.resources[k]) + it.res[k]);
    if (it.needs) n.power = r2(Math.max(0, num(n.power) - .5));
  }
  if (!done) return { error: n.treasury < priceOf(n, it, W) ? 'Not enough in the treasury' : 'Cannot buy that (at its limit, or missing units)' };
  return { done, spent, item: it.name };
}

module.exports = { clamp, num, r1, r2, rid, START, YEAR_MS, MONTH_MS, gd, realAt, monthOf, monthStart, IDEO, UPKEEP, MORALE, laffer, peakTax, eff, DEF, ensure, makeCtx, calc, compact, curve, addNews, step, advance, stepNation, SHOP, priceOf, buy, GRAIN_PER_M };

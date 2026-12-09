// Geography engine: terrain grid, nation territories (land + maritime), per-nation terrain/climate stats and the hidden resource deposits.
const fs = require('fs'), path = require('path');
const T = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'terrain.json'), 'utf8'));
const W = T.w, H = T.h, N = W * H, CELL = T.cell;
const code = c => c.charCodeAt(0), SEA = code('.'), LAKE = code('l');
const grid = new Uint8Array(N);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) grid[y * W + x] = T.rows[y].charCodeAt(x);
const isWater = c => grid[c] === SEA || grid[c] === LAKE;
const isLand = c => !isWater(c);
const ch = c => String.fromCharCode(grid[c]);

// Terrain/climate table.  fert = farmland quality, cost = friction when borders grow, hard = mining difficulty,
// cold / heat = climate hardship, dis = disease burden, wood = timber.
const TER = {
  g: { name: 'Temperate plains & forests', col: '#00c40d', fert: 1.00, cost: 1.0, hard: .15, cold: .20, heat: .10, dis: .25, wood: .6 },
  s: { name: 'Subtropical (savannah etc.)', col: '#9fd400', fert: .85, cost: 1.1, hard: .20, cold: 0, heat: .45, dis: .45, wood: .4 },
  r: { name: 'Rainforest / jungle', col: '#56a700', fert: .55, cost: 1.6, hard: .45, cold: 0, heat: .85, dis: 1.0, wood: 1.0 },
  w: { name: 'Swamp', col: '#8fa64e', fert: .30, cost: 2.0, hard: .60, cold: .15, heat: .35, dis: .90, wood: .2 },
  e: { name: 'Evergreen forest', col: '#006b08', fert: .35, cost: 1.3, hard: .30, cold: .50, heat: 0, dis: .10, wood: 1.0 },
  d: { name: 'Desert', col: '#fffa80', fert: .06, cost: 1.5, hard: .35, cold: .10, heat: .95, dis: .15, wood: 0 },
  t: { name: 'Tundra', col: '#8b5300', fert: .10, cost: 1.5, hard: .55, cold: .85, heat: 0, dis: .05, wood: .1 },
  p: { name: 'Polar desert', col: '#bcfdf8', fert: .01, cost: 2.2, hard: .85, cold: 1.0, heat: 0, dis: 0, wood: 0 },
  m: { name: 'Mountains', col: '#979797', fert: .12, cost: 2.6, hard: .55, cold: .45, heat: .05, dis: .05, wood: .3 },
  M: { name: 'Tall mountains', col: '#636363', fert: .02, cost: 4.5, hard: .90, cold: .75, heat: 0, dis: 0, wood: 0 },
  i: { name: 'Glacier', col: '#d9fcf8', fert: 0, cost: 6.0, hard: 1.0, cold: 1.0, heat: 0, dis: 0, wood: 0 }
};
const LANDKEYS = Object.keys(TER);
const KKM2_PER_CELL = 0.75; // one grid cell = 0.75 thousand sq. km: a nation holds land / 0.75 cells, so its `land` stat sets how big its territory is

// ---------- distance from land (for continental shelf) ----------
const NB8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const nbrs = (c, list = NB8) => { const x = c % W, y = (c / W) | 0, o = []; for (const [dx, dy] of list) { const a = x + dx, b = y + dy; if (a >= 0 && a < W && b >= 0 && b < H) o.push(b * W + a) } return o };
const landDist = new Uint8Array(N).fill(255);
{ const q = []; for (let c = 0; c < N; c++) if (isLand(c)) { landDist[c] = 0; q.push(c) }
  for (let i = 0; i < q.length; i++) { const c = q[i]; if (landDist[c] >= 40) continue; for (const k of nbrs(c, NB8.slice(0, 4))) if (landDist[k] === 255 && isWater(k)) { landDist[k] = landDist[c] + 1; q.push(k) } } }
const SHELF = 10; // sea cells within this many cells of land count as continental shelf

// ---------- tiny heap ----------
class Heap {
  constructor() { this.a = [] }
  get size() { return this.a.length }
  push(x) { const a = this.a; a.push(x); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break;[a[p], a[i]] = [a[i], a[p]]; i = p } }
  pop() { const a = this.a, t = a[0], l = a.pop(); if (a.length) { a[0] = l; let i = 0; for (; ;) { let m = i; const L = 2 * i + 1, R = L + 1; if (L < a.length && a[L][0] < a[m][0]) m = L; if (R < a.length && a[R][0] < a[m][0]) m = R; if (m === i) break;[a[m], a[i]] = [a[i], a[m]]; i = m } } return t }
}

// ---------- territories ----------
// Every nation grows outward from its capital over land, paying each terrain's friction (so borders hug mountains, swamps and ice)
// until it holds as many cells as its `land` stat.  Then the sea is shared out by distance from each coast.
const SEA_RADIUS = 7, TERRITORIAL = 2; // cells: territorial waters, then the wider maritime zone
let cache = null;
// ---- hand-drawn borders: a closed polygon in map percent coordinates; every land cell whose centre lies inside belongs to the nation ----
const cleanBorder = pts => Array.isArray(pts) ? pts.slice(0, 800).map(p => [Math.min(100, Math.max(0, +p[0])), Math.min(100, Math.max(0, +p[1]))]).filter(p => isFinite(p[0]) && isFinite(p[1])) : [];
function polyCells(pts) { // land cells inside the polygon
  pts = cleanBorder(pts); const out = []; if (pts.length < 3) return out;
  let x0 = 100, x1 = 0, y0 = 100, y1 = 0; for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y) }
  const cx0 = Math.max(0, Math.floor(x0 / 100 * W) - 1), cx1 = Math.min(W - 1, Math.ceil(x1 / 100 * W) + 1), cy0 = Math.max(0, Math.floor(y0 / 100 * H) - 1), cy1 = Math.min(H - 1, Math.ceil(y1 / 100 * H) + 1);
  for (let cy = cy0; cy <= cy1; cy++) { const py = (cy + .5) / H * 100;
    for (let cx = cx0; cx <= cx1; cx++) { const px = (cx + .5) / W * 100; let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [xi, yi] = pts[i], [xj, yj] = pts[j]; if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside }
      if (inside && isLand(cy * W + cx)) out.push(cy * W + cx) } }
  return out }
const hasBorder = n => Array.isArray(n.border) && n.border.length >= 3;
function analyse(nations, colonies = []) {
  const list = nations.filter(n => isFinite(+n.x) && isFinite(+n.y));
  const cols = (colonies || []).filter(c => list.some(n => n.id === c.nation));
  const sig = list.map(n => [n.id, Math.round(n.x * 10), Math.round(n.y * 10), Math.round(n.land), hasBorder(n) ? n.border.length + ':' + n.border.reduce((a, p) => a + p[0] * 7 + p[1] * 13, 0).toFixed(2) : ''].join()).join('|') + '#' + cols.map(c => [c.id, c.nation, c.cell, c.cells].join()).join('|');
  if (cache && cache.sig === sig) return cache;
  const own = new Int16Array(N).fill(-1), zone = new Uint8Array(N); // zone 1 land, 2 territorial waters, 3 maritime zone
  const idx = {}, heap = new Heap(), seeds = [];
  const at = n => Math.min(H - 1, Math.max(0, Math.floor(+n.y / 100 * H))) * W + Math.min(W - 1, Math.max(0, Math.floor(+n.x / 100 * W)));
  const colArea = {}; for (const c of cols) colArea[c.nation] = (colArea[c.nation] || 0) + c.cells;
  const drawn = new Set();
  list.forEach((n, i) => { if (hasBorder(n)) { drawn.add(i); for (const c of polyCells(n.border)) if (own[c] < 0) { own[c] = i; zone[c] = 1 } } });
  list.forEach((n, i) => { idx[n.id] = i; seeds.push({ i, cell: at(n), target: drawn.has(i) ? 0 : Math.max(1, Math.round((+n.land || 0) / KKM2_PER_CELL) - (colArea[n.id] || 0)), count: 0 }) });
  for (const c of cols) seeds.push({ i: idx[c.nation], cell: c.cell, target: Math.max(1, c.cells), count: 0, col: c.id });
  const seedSet = new Set();
  seeds.forEach((sd, si) => { // snap each start point to the nearest free land cell
    if (sd.target <= 0) return;
    const start = sd.cell, seen = new Set([start]), q = [start]; let found = -1;
    for (let k = 0; k < q.length && found < 0; k++) { const c = q[k]; if (isLand(c) && !seedSet.has(c)) { found = c; break } for (const m of nbrs(c)) if (!seen.has(m)) { seen.add(m); q.push(m) } }
    if (found >= 0) { seedSet.add(found); sd.start = found; heap.push([0, si, found]) }
  });
  while (heap.size) {
    const [cost, si, c] = heap.pop(), sd = seeds[si], i = sd.i;
    if (own[c] >= 0 || sd.count >= sd.target) continue;
    own[c] = i; zone[c] = 1; sd.count++;
    const x = c % W;
    for (const m of nbrs(c)) { if (own[m] >= 0 || isWater(m)) continue; const diag = (m % W !== x) && (((m / W) | 0) !== ((c / W) | 0)); heap.push([cost + TER[ch(m)].cost * (diag ? 1.414 : 1), si, m]) }
  }
  // sea: multi-source breadth-first from every claimed coast
  const dist = new Uint8Array(N); const q = [];
  for (let c = 0; c < N; c++) if (own[c] >= 0 && zone[c] === 1) for (const m of nbrs(c)) if (isWater(m) && own[m] < 0) { own[m] = own[c]; dist[m] = 1; zone[m] = 2; q.push(m) }
  for (let k = 0; k < q.length; k++) {
    const c = q[k], d = dist[c], lake = grid[c] === LAKE; if (!lake && d >= SEA_RADIUS) continue;
    for (const m of nbrs(c)) if (isWater(m) && own[m] < 0 && (grid[m] === LAKE) === lake) { own[m] = own[c]; dist[m] = d + 1; zone[m] = (lake || d + 1 <= TERRITORIAL) ? 2 : 3; q.push(m) }
  }
  // per-nation terrain & climate statistics
  const stats = {};
  list.forEach((n, i) => stats[n.id] = { cells: 0, coast: 0, sea: 0, comp: {}, frac: {} });
  for (let c = 0; c < N; c++) {
    const i = own[c]; if (i < 0) continue; const s = stats[list[i].id];
    if (zone[c] === 1) { s.cells++; const k = ch(c); s.comp[k] = (s.comp[k] || 0) + 1; if (nbrs(c).some(isWater)) s.coast++ } else if (grid[c] === SEA) s.sea++;
  }
  for (const n of list) {
    const s = stats[n.id], L = Math.max(1, s.cells); let fert = 0, cold = 0, heat = 0, dis = 0, wood = 0;
    for (const k in s.comp) { const f = s.comp[k] / L, t = TER[k]; s.frac[k] = +f.toFixed(4); fert += f * t.fert; cold += f * t.cold; heat += f * t.heat; dis += f * t.dis; wood += f * t.wood }
    const cf = s.coast / L; // sea air moderates extremes
    s.coastal = +cf.toFixed(3); s.fert = +fert.toFixed(3); s.cold = +(cold * (1 - .25 * cf)).toFixed(3); s.heat = +(heat * (1 - .2 * cf)).toFixed(3);
    s.dis = +dis.toFixed(3); s.wood = +wood.toFixed(3);
    s.harsh = +Math.min(1, .55 * s.cold + .45 * s.heat + .1 * Math.min(1, (s.frac.d || 0) + (s.frac.p || 0))).toFixed(3);
    s.dominant = Object.entries(s.comp).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => TER[k].name);
  }
  // which nations share a land border (used for refugees and rebel spill-over)
  const adj = {}; list.forEach(n => adj[n.id] = {});
  for (let c = 0; c < N; c++) { const i = own[c]; if (i < 0 || zone[c] !== 1) continue; for (const m of nbrs(c, NB8.slice(0, 4))) { const j = own[m]; if (j >= 0 && j !== i && zone[m] === 1) { adj[list[i].id][list[j].id] = 1; adj[list[j].id][list[i].id] = 1 } } }
  for (const n of list) stats[n.id].colonyCells = colArea[n.id] || 0;
  cache = { sig, own, zone, idx, list, stats, adj }; return cache;
}

// Run-length encoded territory rows for the client.  value = (nationIndex+1)*4 + zone.  `hide` blanks one nation completely.
function territory(a, hideId) {
  const hi = hideId != null && a.idx[hideId] != null ? a.idx[hideId] : -2, rows = [];
  for (let y = 0; y < H; y++) { const row = []; let last = -1, run = 0;
    for (let x = 0; x < W; x++) { const c = y * W + x, i = a.own[c], v = (i < 0 || i === hi) ? 0 : (i + 1) * 4 + a.zone[c];
      if (v === last) run++; else { if (run) row.push(last, run); last = v; run = 1 } }
    row.push(last, run); rows.push(row) }
  return { ids: a.list.map(n => n.id), rows };
}

// ---------- resource deposits (secret) ----------
// land: weight per terrain letter.  sea: [shelf weight, deep weight].  y = output per month at 100% richness, p = price (GBP million per unit),
// min = research needed to extract it (offshore needs +15).  n = deposits on land, ns = in the sea.
const RES = {
  coal:      { n: 'Coal', col: '#3b3b3b', y: 40, p: .35, min: 0, land: { g: 1.4, e: 1.0, w: 1.6, m: .7, t: .5, s: .4, d: .2, M: .1, p: .15 }, count: 56 },
  iron:      { n: 'Iron', col: '#a0522d', y: 30, p: .50, min: 0, land: { m: 1.6, g: 1.0, e: 1.4, t: .7, M: .8, s: .6, d: .3 }, count: 46 },
  copper:    { n: 'Copper', col: '#d2691e', y: 14, p: 1.3, min: 5, land: { m: 2.2, M: 1.4, d: 1.0, t: .5, s: .4, r: .5, e: .5, g: .3 }, count: 28 },
  gold:      { n: 'Gold', col: '#e6b800', y: 1.2, p: 24, min: 0, land: { m: 1.8, M: 1.2, r: .9, t: .8, d: .7, s: .4, e: .4, g: .2 }, count: 20 },
  silver:    { n: 'Silver', col: '#c0c0c8', y: 6, p: 3, min: 0, land: { m: 1.6, M: 1.0, d: 1.0, t: .4, s: .3 }, count: 18 },
  diamonds:  { n: 'Diamonds', col: '#5ee6e6', y: .5, p: 40, min: 0, land: { t: 1.2, e: 1.0, s: 1.0, d: .6, g: .1 }, count: 8 },
  oil:       { n: 'Oil', col: '#111111', y: 12, p: 1.5, min: 10, land: { d: 1.8, g: .7, w: 1.3, t: .9, s: .7, p: .2 }, sea: [1, 0], count: 24, ns: 12 },
  gas:       { n: 'Natural gas', col: '#ff7f50', y: 14, p: .8, min: 25, land: { d: .5, g: .5, t: .9, w: .7, s: .3 }, sea: [.8, 0], count: 10, ns: 10, withOil: .55 },
  rare:      { n: 'Rare earths', col: '#9b30ff', y: 1.2, p: 18, min: 55, land: { m: 1.0, M: .8, d: .9, t: .7, e: .3 }, count: 14 },
  aluminium: { n: 'Aluminium', col: '#7fb2d9', y: 30, p: .6, min: 25, land: { r: 2.0, s: 1.6, w: .6, g: .2 }, count: 24 },
  titanium:  { n: 'Titanium', col: '#4d6d8c', y: 6, p: 4, min: 40, land: { s: 1.0, m: .8, M: .6, r: .5, g: .3, e: .3 }, count: 14, coastal: 2 },
  tin:       { n: 'Tin', col: '#8e9aa6', y: 6, p: 2.5, min: 0, land: { r: 1.2, m: 1.5, M: .6, t: .3, s: .5 }, count: 14 },
  nickel:    { n: 'Nickel', col: '#6b8e6b', y: 8, p: 2.2, min: 20, land: { r: 1.0, t: 1.0, m: .8, e: .6, s: .4 }, count: 12 },
  leadzinc:  { n: 'Lead & zinc', col: '#556b8d', y: 20, p: .7, min: 0, land: { m: 1.4, g: .9, e: .5, d: .4 }, count: 22 },
  saltpetre: { n: 'Saltpetre', col: '#f4f4f4', y: 25, p: .9, min: 0, land: { d: 2.5, s: .2 }, count: 12 },
  phosphate: { n: 'Phosphate', col: '#c8a2c8', y: 20, p: .5, min: 10, land: { d: 1.0, s: .6, g: .4 }, sea: [.3, 0], count: 14, ns: 4 },
  rubber:    { n: 'Rubber', col: '#2e8b57', y: 18, p: 1.2, min: 0, land: { r: 2.5, s: 1.0 }, count: 18 },
  uranium:   { n: 'Uranium', col: '#7cfc00', y: .3, p: 60, min: 60, land: { m: 1.0, M: .8, d: 1.0, t: .8 }, count: 6 },
  fish:      { n: 'Fish', col: '#1e90ff', y: 60, p: .3, min: 0, land: {}, sea: [1, 0], count: 0, ns: 18 },
  manganese: { n: 'Manganese nodules', col: '#8b4789', y: 10, p: 1.5, min: 70, land: {}, sea: [0, 1], count: 0, ns: 8 }
};
const RESKEYS = Object.keys(RES);
const mulberry = s => () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 };

function generate(seed = 1905) {
  const rnd = mulberry(seed), out = [], coastal = new Uint8Array(N);
  for (let c = 0; c < N; c++) if (isLand(c) && nbrs(c).some(isWater)) coastal[c] = 1;
  const cumFor = (r, sea) => { const cum = new Float64Array(N); let s = 0;
    for (let c = 0; c < N; c++) { let w = 0;
      if (!sea && isLand(c)) w = (r.land[ch(c)] || 0) * (r.coastal && coastal[c] ? r.coastal : 1);
      else if (sea && grid[c] === SEA && r.sea) { const d = landDist[c]; w = d <= SHELF ? (r.sea[0] || 0) : (r.sea[1] || 0) * (d > SHELF + 4 ? 1 : 0) }
      s += w; cum[c] = s } return cum };
  const pick = cum => { const tot = cum[N - 1]; if (!tot) return -1; const x = rnd() * tot; let lo = 0, hi = N - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < x) lo = m + 1; else hi = m } return lo };
  const far = (list, c) => !list.some(o => { const dx = (o % W) - (c % W), dy = ((o / W) | 0) - ((c / W) | 0); return dx * dx + dy * dy < 36 });
  let n = 0; const add = (t, c, rich) => { out.push({ id: 'd' + (n++).toString(36), t, c, r: Math.round(rich) }); return c };
  const richness = c => { let r = 12 + 88 * Math.pow(rnd(), 1.5); if (isLand(c)) { const k = ch(c); if (k === 'm' || k === 'M') r += 8 } return Math.max(5, Math.min(100, r)) };
  const placed = {};
  for (const k of RESKEYS) { const r = RES[k]; placed[k] = [];
    for (const sea of [false, true]) { const want = sea ? (r.ns || 0) : (r.count || 0); if (!want) continue; const cum = cumFor(r, sea);
      for (let i = 0, tries = 0; i < want && tries < want * 40; tries++) { const c = pick(cum); if (c < 0) break; if (!far(placed[k], c)) continue; placed[k].push(c); add(k, c, richness(c)); i++ } } }
  // natural gas tends to sit on top of oil
  for (const o of placed.oil) if (rnd() < RES.gas.withOil) { const cands = []; for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { const x = o % W + dx, y = ((o / W) | 0) + dy; if (x < 0 || y < 0 || x >= W || y >= H) continue; const c = y * W + x; if (isWater(c) === isWater(o) && (isLand(c) ? !!RES.gas.land[ch(c)] : landDist[c] <= SHELF && grid[c] === SEA)) cands.push(c) }
    if (cands.length) add('gas', cands[(rnd() * cands.length) | 0], richness(o)) }
  return out;
}

const cellOfPct = (x, y) => Math.min(H - 1, Math.max(0, Math.floor(y / 100 * H))) * W + Math.min(W - 1, Math.max(0, Math.floor(x / 100 * W)));
const areaOf = pts => { const c = polyCells(pts); return { cells: c.length, km2: Math.round(c.length * KKM2_PER_CELL * 1000) } };
const pctOfCell = c => ({ x: +(((c % W) + .5) / W * 100).toFixed(2), y: +((((c / W) | 0) + .5) / H * 100).toFixed(2) });
module.exports = { areaOf, polyCells, cleanBorder, hasBorder, pctOfCell, nbrs, W, H, N, CELL, TER, LANDKEYS, RES, RESKEYS, SHELF, analyse, territory, generate, grid, isLand, isWater, ch, landDist, cellOfPct, KKM2_PER_CELL, imgW: T.imgW, imgH: T.imgH };

# Build terrain.json (grid of terrain classes) from the painted terrain map.  Usage: python3 tools/build_terrain.py map.png terrain.json
import sys, json
from PIL import Image
from collections import Counter, deque
src, out = sys.argv[1], sys.argv[2]
CELL = 6
im = Image.open(src).convert("RGB"); W, H = im.size
PAL = {'.':(0x8e,0xb3,0xb0),'p':(0xbc,0xfd,0xf8),'i':(0xd9,0xfc,0xf8),'g':(0x00,0xc4,0x0d),'s':(0x9f,0xd4,0x00),
       'e':(0x00,0x6b,0x08),'t':(0x8b,0x53,0x00),'r':(0x56,0xa7,0x00),'d':(0xff,0xfa,0x80),'m':(0x97,0x97,0x97),
       'M':(0x63,0x63,0x63),'w':(0x8f,0xa6,0x4e)}
cache = {}
def cls(px):
    if px in cache: return cache[px]
    best, bd = 'x', 1e9
    for k, c in PAL.items():
        d = sum((a-b)**2 for a, b in zip(px, c))
        if d < bd: best, bd = k, d
    if bd > 55*55: best = 'x'
    cache[px] = best; return best
px = im.load(); GW, GH = (W+CELL-1)//CELL, (H+CELL-1)//CELL
rows = []
for gy in range(GH):
    row = []
    for gx in range(GW):
        v = Counter()
        for y in range(gy*CELL, min(H, gy*CELL+CELL)):
            for x in range(gx*CELL, min(W, gx*CELL+CELL)):
                v[cls(px[x, y])] += 1
        sea = v['.']; land = sum(n for k, n in v.items() if k not in '.x')
        if sea >= land: row.append('.'); continue
        if v['i'] >= 5: row.append('i'); continue
        row.append(max((k for k in v if k not in '.xi'), key=lambda k: v[k]))
    rows.append(row)
# distinguish open ocean from enclosed lakes
seen = [[False]*GW for _ in range(GH)]; dq = deque()
for x in range(GW):
    for y in (0, GH-1):
        if rows[y][x] == '.': seen[y][x] = True; dq.append((x, y))
for y in range(GH):
    for x in (0, GW-1):
        if rows[y][x] == '.' and not seen[y][x]: seen[y][x] = True; dq.append((x, y))
while dq:
    x, y = dq.popleft()
    for dx, dy in ((1,0),(-1,0),(0,1),(0,-1)):
        a, b = x+dx, y+dy
        if 0 <= a < GW and 0 <= b < GH and not seen[b][a] and rows[b][a] == '.': seen[b][a] = True; dq.append((a, b))
for y in range(GH):
    for x in range(GW):
        if rows[y][x] == '.' and not seen[y][x]: rows[y][x] = 'l'
json.dump({"w": GW, "h": GH, "cell": CELL, "imgW": W, "imgH": H, "rows": ["".join(r) for r in rows]}, open(out, "w"), separators=(",", ":"))
c = Counter("".join("".join(r) for r in rows)); print(GW, GH, dict(c))

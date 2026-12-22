"""Turn the city's building footprints (H-GAC lidar building models, heights in metres) into data/buildings.json.
Usage: python3 build_buildings.py RAW_DIR OUT_DIR      (RAW_DIR holds building.json from utility-map/tools/fetch_3d.py)
Each output row: [height in decimetres, outer ring, hole, hole, ...]; rings are flat lists of whole numbers in the
same units as the other map files: x = (lon + 95.40) * 1e6, y = (lat - 29.735) * 1e6. Rings are not closed."""
import sys, json, math
from shapely.geometry import Polygon, box, MultiPolygon
from shapely.validation import make_valid
raw, out = sys.argv[1], sys.argv[2]
LON0, LAT0 = -95.40, 29.735
KX = math.cos(math.radians(LAT0 + 0.0175)) * 111320 / 1e6; KY = 110860 / 1e6      # metres per unit
EXT = box(0, 0, 50000, 35000)
def polys(g):
    if g.is_empty: return []
    if g.geom_type == 'Polygon': return [g]
    if g.geom_type in ('MultiPolygon', 'GeometryCollection'): return [p for q in g.geoms for p in polys(q)]
    return []
def ring(r):
    c = [(round(x), round(y)) for x, y in r.coords[:-1]]
    o = [c[0]]
    for p in c[1:]:
        if p != o[-1]: o.append(p)
    if len(o) > 1 and o[0] == o[-1]: o.pop()
    return [v for p in o for v in p] if len(o) >= 3 else None
rows, skipped, verts = [], 0, 0
for f in json.load(open(f'{raw}/building.json')):
    a, g = f['attributes'], f.get('geometry')
    ridge, eave = a.get('BLDGHEIGHT'), a.get('EAVEHEIGHT')
    if not g or ridge is None: skipped += 1; continue
    h = (ridge + eave) / 2 if eave and a.get('ROOFFORM') in ('Gable', 'Hip', 'Shed') and eave < ridge else ridge
    if h < 2.2: skipped += 1; continue
    shape = Polygon()
    rings = [Polygon([((x - LON0) * 1e6, (y - LAT0) * 1e6) for x, y in r]) for r in g['rings'] if len(r) >= 4]
    for p in sorted(rings, key=lambda p: -p.area):                       # even-odd: inner rings cut holes
        p = make_valid(p)
        shape = shape.symmetric_difference(p) if not shape.is_empty else p
    shape = shape.intersection(EXT)
    for p in polys(shape):
        p = p.simplify(3, preserve_topology=True)
        if p.is_empty or p.area * KX * KY < 12: continue
        rs = [ring(p.exterior)] + [ring(i) for i in p.interiors if Polygon(i).area * KX * KY >= 6]
        if rs[0] is None: continue
        rs = [r for r in rs if r]
        rows.append([round(h * 10)] + rs); verts += sum(len(r) // 2 for r in rs)
rows.sort(key=lambda r: (r[1][1] // 2000, r[1][0]))
with open(f'{out}/buildings.json', 'w') as fh:
    fh.write('[\n' + ',\n'.join(json.dumps(r, separators=(',', ':')) for r in rows) + '\n]\n')
print(len(rows), 'buildings,', verts, 'corners,', skipped, 'skipped (no height or under 2.2 m)')

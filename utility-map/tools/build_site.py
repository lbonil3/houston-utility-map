"""Pack the raw site-report layers (from fetch_site.py) into the two files the report loads:
  site.json     flood zones, base flood elevations, easements, closure permits, capital projects, districts
  lotinfo.json  one row per lot, in the same order as lots.json: zip, legal description, building area, HCAD land area, key map
Usage: python3 build_site.py RAW_DIR_OF_FIRST_PULL RAW_DIR_OF_SITE_PULL OUT_DIR
Each row of site.json is [kind, shape, ...facts]. A shape is a list of flat [x, y, x, y, ...] lists: the rings of one polygon
(outer first) or the parts of one line. Points are a single [x, y].
Coordinates use the map's units: x = (lon + 95.40) * 1e6, y = (lat - 29.735) * 1e6.
Owner names, mailing addresses and appraised values are never read."""
import collections, datetime, json, os, sys
from shapely.geometry import LineString, MultiPolygon, Polygon, box
from shapely.validation import make_valid

RAW1, RAW, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
LON0, LAT0 = -95.40, 29.735
CLIP = box(-3000, -2500, 53000, 37500)      # the sample area plus the margin used by fetch_site.py
TOL = 4                                     # simplify tolerance, about 0.4 m
A = lambda f: f["attributes"]


def load(n):
    p = f"{RAW}/{n}.json"
    return json.load(open(p)) if os.path.exists(p) else []


def xy(c): return (round((c[0] - LON0) * 1e6), round((c[1] - LAT0) * 1e6))
def flat(coords): return [v for c in coords for v in (int(c[0]), int(c[1]))]
def s(v):
    if v is None: return None
    v = " ".join(str(v).split())
    return v or None
def day(ms):
    if ms is None: return None
    try: return (datetime.datetime(1970, 1, 1) + datetime.timedelta(milliseconds=ms)).strftime("%Y-%m-%d")
    except Exception: return None


def polys(f):
    """Clipped, simplified polygons of a feature, each as a list of rings (outer first)."""
    rings = [[xy(c) for c in r] for r in f.get("geometry", {}).get("rings", []) if len(r) >= 4]
    if not rings: return []
    # ArcGIS lists outer rings and holes together; even-odd over all rings gives the right area
    g = None
    for r in rings:
        p = make_valid(Polygon(r))
        g = p if g is None else g.symmetric_difference(p)
    g = make_valid(g.intersection(CLIP)).simplify(TOL, preserve_topology=True)
    parts = [g] if isinstance(g, Polygon) else [p for p in getattr(g, "geoms", []) if isinstance(p, Polygon)]
    out = []
    for p in parts:
        if p.is_empty or p.area < 40: continue
        out.append([flat(list(p.exterior.coords)[:-1])] + [flat(list(h.coords)[:-1]) for h in p.interiors if Polygon(h).area >= 40])
    return out


def lines(f):
    out = []
    for path in f.get("geometry", {}).get("paths", []):
        if len(path) < 2: continue
        g = LineString([xy(c) for c in path]).intersection(CLIP).simplify(TOL)
        for p in ([g] if g.geom_type == "LineString" else getattr(g, "geoms", [])):
            if p.geom_type == "LineString" and not p.is_empty and p.length > 3: out.append(flat(p.coords))
    return out


rows = []

# FEMA flood zones. Minimal-hazard Zone X is the default, so only the zones that matter are kept.
ZONE = {("AE", "FLOODWAY"): "FW", ("AE", ""): "AE", ("X", "0.2 PCT ANNUAL CHANCE FLOOD HAZARD"): "X500"}
for f in load("flood_zone"):
    z = ZONE.get((s(A(f)["FLD_ZONE"]) or "", s(A(f)["ZONE_SUBTY"]) or ""))
    if not z:
        if (s(A(f)["FLD_ZONE"]), s(A(f)["ZONE_SUBTY"])) != ("X", "AREA OF MINIMAL FLOOD HAZARD"): print("unhandled flood zone", A(f)["FLD_ZONE"], A(f)["ZONE_SUBTY"])
        continue
    for rings in polys(f): rows.append(["fz", rings, z])
for f in load("flood_bfe"):
    if lines(f): rows.append(["bf", lines(f), A(f)["ELEV"]])

# Easements the city has mapped. Two sources: polygons kept with the storm drain records, and survey parcels kept by Real Estate.
ETYPE = {"UTL": "Utility", "SS": "Sanitary sewer", "WL": "Water line", "STM": "Storm sewer", "DR": "Drainage", "DRAINAGE": "Drainage", "DRIVEWAY": "Driveway"}
EOWN = {"COH": "City of Houston", "HCFCD": "Harris County Flood Control District", "Harris County": "Harris County", "Other": "Other owner", "DRIVEWAY": None}
for f in load("ease_storm"):
    a = A(f); t = ETYPE.get((s(a["TYPE"]) or "").upper(), None)
    for rings in polys(f): rows.append(["ez", rings, t, a["WIDTH"] if a["WIDTH"] else None, EOWN.get(s(a["OWNEDBY"]), s(a["OWNEDBY"]))])
for name, kind in [("ease_stormsewer", "Storm sewer"), ("ease_utility", "Utility"), ("ease_water", "Water line"), ("ease_row", "Street right of way")]:
    for f in load(name):
        if lines(f): rows.append(["el", lines(f), kind, s(A(f).get("PARCEL_NUM"))])
for f in load("ease_meter_pt"):              # the city publishes the same points under two layer names; kept once
    g = f.get("geometry")
    if g and CLIP.contains(box(*xy((g["x"], g["y"])), *xy((g["x"], g["y"])))): rows.append(["ep", list(xy((g["x"], g["y"]))), "Water meter", s(A(f).get("PARCEL_NUM"))])

# Street and sidewalk closure permits (current). The city's street-cut permit layer stops in December 2020, so it is left out.
for f in load("permit_mobility"):
    a = A(f)
    if s(a["PERMITSTATUS"]) in ("DENIED",): continue
    if lines(f):
        rows.append(["mp", lines(f), s(a["PERMITTYPE"]), s(a["PERMITSTATUS"]), s(a["COMPANYNAME"]), s(a["STREETNAME"]), s(a["STARTINGBLOCK"]), s(a["ENDINGBLOCK"]),
                     s(a["SIDEOFSTREET"]), a["LANESBLOCKED"], day(a["DATEFROM"]), day(a["DATETO"]), s(a["SW_OBSTRUCTION"]), a["PERMITNUMBER"]])

# Capital projects: active and programmed only. The "completed in the last 18 months" layers hold work from 2005 on, so they are left out.
# The active layers also keep finished and long-untouched entries, so a project stays only if its construction ends after mid 2026,
# or it has no end date and the city touched its record in 2025 or later.
meta = json.load(open(f"{RAW}/site_meta.json")) if os.path.exists(f"{RAW}/site_meta.json") else {"cip_layers": {}}
STAGE = {"E": "Design", "C": "Construction", "P": "Planned"}
seen = set()
for lid, label in meta["cip_layers"].items():
    status, cat = label.split("|")
    if status == "Completed": continue
    for f in load(f"cip_{lid}"):
        a = A(f); parts = lines(f)
        key = (s(a["PROJ_NO"]), json.dumps(parts))
        end, mod = day(a["CONST_END"]), day(a["MOD_DATE"])
        live = end >= "2026-07-01" if end else (mod or "") >= "2025-01-01"
        if parts and live and key not in seen:
            seen.add(key)
            rows.append(["cp", parts, cat, s(a["PROJ_NO"]), s(a["PRO_DESC"]), STAGE.get(s(a["STAGE"]), s(a["STAGE"])), day(a["CONST_STAR"]), day(a["CONST_END"]), day(a["MOD_DATE"])])

# Districts and overlays
for f in load("council"):
    for rings in polys(f): rows.append(["cd", rings, s(A(f)["DISTRICT"])])
for f in load("superneighborhood"):
    for rings in polys(f): rows.append(["sn", rings, s(A(f)["SNBNAME"])])
for f in load("historic"):
    for rings in polys(f): rows.append(["hd", rings, s(A(f)["NAME"]), (day(A(f)["DATE_EST"]) or "")[:4] or None])
for f in load("minlot"):
    for rings in polys(f): rows.append(["ml", rings, A(f)["LOTSIZE"], s(A(f)["ORDINANCE"])])
for f in load("buildline"):
    for rings in polys(f): rows.append(["bl", rings, A(f).get("BLD__LINE"), s(A(f).get("ORDINANCE_"))])
for f in load("watershed"):
    for rings in polys(f): rows.append(["ws", rings, s(A(f)["WTSHNAME"])])
for f in load("cbd"):
    for rings in polys(f): rows.append(["cb", rings])

with open(f"{OUT}/site.json", "w") as fh:
    fh.write("[\n" + ",\n".join(json.dumps(r, separators=(",", ":")) for r in rows) + "\n]\n")
print("site.json", len(rows), collections.Counter(r[0] for r in rows), os.path.getsize(f"{OUT}/site.json"))

# Extra facts per lot, in the order build_data.py writes lots.json (same grouping of stacked accounts by outline).
info = {A(f)["HCAD_NUM"]: A(f) for f in load("parcel_info")}
def lxy(lon, lat): return round((lon - LON0) * 1e6), round((lat - LAT0) * 1e6)
groups = collections.OrderedDict()
for f in json.load(open(f"{RAW1}/parcel.json")):
    rings = f.get("geometry", {}).get("rings") or []
    if not rings: continue
    def area(r): return abs(sum(r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1] for i in range(len(r) - 1)))
    ring = max(rings, key=area)
    fl = []
    for c in ring[:-1] if ring[0] == ring[-1] else ring: fl.extend(lxy(c[0], c[1]))
    if len(fl) < 6: continue
    groups.setdefault(tuple(fl), []).append(A(f)["HCAD_NUM"])
out, missing = [], 0
for fl, nums in groups.items():
    recs = [info[n] for n in nums if n in info]
    if not recs: missing += 1; out.append([None, None, None, None, None]); continue
    def most(k):
        vals = [s(r[k]) for r in recs if s(r[k])]
        return collections.Counter(vals).most_common(1)[0][0] if vals else None
    def legal(r): return " ".join(x for x in (s(r[f"Legal_Dscr_{i}"]) for i in (1, 2, 3, 4)) if x) or None
    if len(recs) == 1: lg = legal(recs[0])
    else:                                    # stacked accounts (condo units): keep the part of the description they share
        parts = [[x for x in (s(r[f"Legal_Dscr_{i}"]) for i in (1, 2, 3, 4)) if x] for r in recs]
        shared = [x for x in parts[0] if all(x in p for p in parts)]
        lg = " ".join(shared) or None
    bld = sum(r["Total_Building_Area"] or 0 for r in recs)
    land = max((r["Total_Land_Area"] or 0) for r in recs)
    out.append([most("Site_addr_3"), lg, round(bld) or None, round(land) or None, most("Key_Map")])
with open(f"{OUT}/lotinfo.json", "w") as fh:
    fh.write("[\n" + ",\n".join(json.dumps(r, separators=(",", ":")) for r in out) + "\n]\n")
print("lotinfo.json", len(out), "lots with no extra record:", missing, os.path.getsize(f"{OUT}/lotinfo.json"))

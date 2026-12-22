"""Turn raw ArcGIS JSON pulls (one file per layer, arrays of features) into the compact files the map page loads.
Usage: python3 build_data.py RAW_DIR OUT_DIR"""
import json, sys, datetime
RAW, OUT = sys.argv[1], sys.argv[2]
LON0, LAT0 = -95.40, 29.735          # south-west corner of the sample area
BBOX = [-95.40, 29.735, -95.35, 29.770]
def load(n): return json.load(open(f"{RAW}/{n}.json"))
def xy(lon, lat): return round((lon - LON0) * 1e6), round((lat - LAT0) * 1e6)
def path(f):
    out = []
    for p in f["geometry"].get("paths", [])[:1]:
        for c in p: out.extend(xy(c[0], c[1]))
    return out
def year(ms):
    if ms is None: return None
    try: y = (datetime.datetime(1970, 1, 1) + datetime.timedelta(milliseconds=ms)).year
    except Exception: return None
    return y if 1880 <= y <= 2026 else None
def s(v):
    if v is None: return None
    v = str(v).strip()
    return v if v and v.upper() not in ("NO PLAN", "UNKNOWN", "NONE", "N/A") else None
def addr(v):
    v = s(v)
    return v.split(",")[0].strip() if v else None
def num(v, nd=2):
    if v in (None, 0, 0.0): return None
    v = round(float(v), nd)
    return int(v) if v == int(v) else v
mats = {}
def mat(desc):
    d = s(desc)
    if not d: return None
    name, _, code = d.rpartition(" - ")
    if not name: name, code = d, d
    mats[code] = name
    return code
def owner(v):
    v = s(v)
    return None if v in (None, "City of Houston", "City") else v
def dump(name, rows):
    with open(f"{OUT}/{name}.json", "w") as fh:
        fh.write("[\n" + ",\n".join(json.dumps(r, separators=(",", ":")) for r in rows) + "\n]\n")
    print(name, len(rows))

A = lambda f: f["attributes"]
water = [[path(f), s(A(f)["ASSETTYPEDesc"]), num(A(f)["diameter"]), mat(A(f)["materialDesc"]),
          year(A(f)["installdate"]) or year(A(f)["inservicedate"]), addr(A(f)["address"]), s(A(f)["plannumber"]),
          owner(A(f)["ownedbyDesc"])] for f in load("water") if "geometry" in f]
sewer = [[path(f), s(A(f)["ASSETTYPEDesc"]), num(A(f)["diameter"]), mat(A(f)["materialDesc"]), year(A(f)["installdate"]),
          addr(A(f)["address"]), s(A(f)["plannumber"]), owner(A(f)["ownedbyDesc"]), num(A(f)["upelev"]), num(A(f)["downelev"]),
          s(A(f)["rehabmethodDesc"]), year(A(f)["rehabcompletiondate"])] for f in load("sewer") if "geometry" in f]
ds = json.load(open(f"{RAW}/dom_storm.json")); di = json.load(open(f"{RAW}/dom_inlet.json"))
def dom(d, k, v): return None if v is None else d.get(k, {}).get(str(v), str(v))
def smat(v):
    if v in (None, "UNK"): return None
    mats[v] = ds["MATERIAL"].get(v, v); return v
storm = [[path(f), dom(ds, "PIPETYPE", A(f)["PIPETYPE"]), num(A(f)["WIDTH"]), num(A(f)["HEIGHT"]), dom(ds, "MAINSHAPE", A(f)["MAINSHAPE"]),
          smat(A(f)["MATERIAL"]), year(A(f)["INSTALLDATE"]), addr(A(f)["Address"]), s(A(f)["PLANNUMBER"]),
          owner(dom(ds, "OWNEDBY", A(f)["OWNEDBY"])), num(A(f)["UPELEV"]), num(A(f)["DOWNELEV"])] for f in load("storm") if "geometry" in f]
points = []
for f in load("hydrant"):
    a = A(f); points.append(["h", *xy(f["geometry"]["x"], f["geometry"]["y"]), s(a["ASSETGROUPDesc"]), addr(a["address"]),
                             year(a.get("installdate")) or year(a.get("inservicedate")), s(a.get("plannumber")), num(a.get("diameter")), num(a.get("barreldiameter"))])
for f in load("manhole"):
    a = A(f); points.append(["m", *xy(f["geometry"]["x"], f["geometry"]["y"]), s(a["ASSETTYPEDesc"]), addr(a["address"]),
                             year(a.get("installdate")), s(a.get("plannumber")), s(a.get("manholenumber")), mat(a.get("materialDesc"))])
for f in load("inlet"):
    a = A(f); points.append(["i", *xy(f["geometry"]["x"], f["geometry"]["y"]), dom(di, "INLETTYPE", a["INLETTYPE"]), addr(a["ADDRESS"]),
                             year(a["INSTALLDATE"]), s(a["PLANNUMBER"]), num(a["DEPTH"]), owner(dom(di, "OWNEDBY", a["OWNEDBY"]))])
streets = [[path(f), s(A(f)["FULL_NAME"]), s(A(f)["ROAD_CLASS"])] for f in load("street") if A(f)["ROAD_CLASS"] not in ("ABANDON",)]
# property lots: outline, HCAD account, site address, land use, year built, number of stacked accounts (condo units).
# Owner names, mailing addresses and appraised values are in the source and are deliberately left out.
import collections, os
lots = []
if os.path.exists(f"{RAW}/parcel.json"):
    groups = collections.OrderedDict()
    for f in load("parcel"):
        rings = f.get("geometry", {}).get("rings") or []
        if not rings: continue
        def area(r): return abs(sum(r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1] for i in range(len(r) - 1)))
        ring = max(rings, key=area)
        flat = []
        for c in ring[:-1] if ring[0] == ring[-1] else ring: flat.extend(xy(c[0], c[1]))
        if len(flat) < 6: continue
        groups.setdefault(tuple(flat), []).append(A(f))
    for flat, recs in groups.items():
        addrs = [s(a["Site_addr_1"]) for a in recs if s(a["Site_addr_1"])]
        ad = None
        if addrs:
            toks = [a.split() for a in addrs]; common = []
            for parts in zip(*toks):
                if all(p == parts[0] for p in parts): common.append(parts[0])
                else: break
            ad = " ".join(common) or addrs[0]
            if ad.startswith("0 "): ad = ad[2:]            # HCAD uses 0 for lots with no house number
        def most(key):
            vals = [s(a[key]) for a in recs if s(a[key])]
            return collections.Counter(vals).most_common(1)[0][0] if vals else None
        yr = most("Yr_Impr")
        yr = int(yr) if yr and yr.isdigit() and 1800 < int(yr) <= 2026 else None
        lots.append([list(flat), recs[0]["HCAD_NUM"] if len(recs) == 1 else None, ad, most("landuse_dscr"), yr, len(recs)])
for n, r in [("water", water), ("sewer", sewer), ("storm", storm), ("points", points), ("streets", streets)] + ([("lots", lots)] if lots else []): dump(n, r)
json.dump({"snapshot": "2026-12-21", "origin": [LON0, LAT0], "bbox": BBOX, "materials": mats,
           "sources": {"water": "HW/WaterUNPublic layer 4 and 1", "sewer": "HW/WastewaterUNPublic layer 4 and 3",
                       "storm": "TDO/StormwaterUtilities layer 18 and 13", "streets": "DIR/LandbaseandRoads_gx layer 9", "lots": "DIR/LandbaseandRoads_gx layer 6 (HCAD parcels, tax year 2024)"}},
          open(f"{OUT}/meta.json", "w"), indent=1)

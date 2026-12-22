"""Build the terrain files the map page loads from USGS 3DEP 1-metre DEM tiles.
Usage: python3 build_terrain.py OUT_DIR TILE.tif [TILE.tif ...]
Writes OUT_DIR/elevation.png (ground elevation, 0.1 ft steps packed into red and green),
OUT_DIR/contours.json and OUT_DIR/terrain.json (grid size, value range, source)."""
import json, sys
import numpy as np, rasterio
from rasterio.warp import reproject, Resampling
from rasterio.transform import from_origin
from PIL import Image
import contourpy, shapely

OUT, TILES = sys.argv[1], sys.argv[2:]
LON0, LAT0, LON1, LAT1 = -95.40, 29.735, -95.35, 29.770      # same sample area as build_data.py
W, H = 2415, 1940                                            # about 2 m per cell
M2FT = 3.280839895
OFFSET, STEP = 100.0, 0.1                                    # stored value = (feet + OFFSET) / STEP
INTERVAL, INDEX = 1, 5                                      # contour spacing in feet

tr = from_origin(LON0, LAT1, (LON1 - LON0) / W, (LAT1 - LAT0) / H)
dem = np.full((H, W), np.nan, np.float32)
for p in TILES:
    part = np.full((H, W), np.nan, np.float32)
    with rasterio.open(p) as src:
        reproject(rasterio.band(src, 1), part, dst_transform=tr, dst_crs="EPSG:4269", dst_nodata=np.nan,
                  resampling=Resampling.average, num_threads=4)
    dem = np.where(np.isnan(dem), part, dem)
ft = dem * M2FT
holes = np.isnan(ft)
print("cells", ft.size, "empty", int(holes.sum()))
if holes.any():                                              # fill the few gaps with the area's median
    ft[holes] = np.nanmedian(ft)
q = np.percentile(ft, [0, 1, 2, 5, 25, 50, 75, 95, 98, 99, 100])
print("feet percentiles 0/1/2/5/25/50/75/95/98/99/100:", np.round(q, 1))

v = np.clip(np.round((ft + OFFSET) / STEP), 0, 65535).astype(np.uint16)
rgb = np.zeros((H, W, 3), np.uint8); rgb[..., 0] = v >> 8; rgb[..., 1] = v & 255
Image.fromarray(rgb, "RGB").save(f"{OUT}/elevation.png", optimize=False, compress_level=9)

# contours from a smoothed 4 m copy, so lidar speckle does not become thousands of tiny rings
small = ft.reshape(H // 2, 2, W // 2 + (W % 2 == 0) * 0, 2).mean(axis=(1, 3)) if W % 2 == 0 else ft[:, :W - 1].reshape(H // 2, 2, (W - 1) // 2, 2).mean(axis=(1, 3))
k = np.exp(-0.5 * (np.arange(-4, 5) / 1.6) ** 2); k /= k.sum()
def blur(a, axis):
    pad = [(0, 0), (0, 0)]; pad[axis] = (4, 4)
    b = np.pad(a, pad, mode="edge"); out = np.zeros_like(a)
    for i, w in enumerate(k):
        out += w * (b[i:i + a.shape[0], :] if axis == 0 else b[:, i:i + a.shape[1]])
    return out
sm = blur(blur(small.astype(np.float64), 0), 1)
sh, sw = sm.shape
xs = (np.arange(sw) + 0.5) * 2 * (LON1 - LON0) / W           # degrees east of LON0
ys = (LAT1 - LAT0) - (np.arange(sh) + 0.5) * 2 * (LAT1 - LAT0) / H   # degrees north of LAT0
gen = contourpy.contour_generator(x=xs * 1e6, y=ys * 1e6, z=sm)
KX, KY = np.cos(np.radians(LAT0 + 0.0175)) * 111320 / 1e6, 110860 / 1e6   # metres per unit, as in the page
rows, npts = [], 0
lo, hi = int(np.floor(sm.min() / INTERVAL) * INTERVAL), int(np.ceil(sm.max() / INTERVAL) * INTERVAL)
for level in range(lo, hi + 1, INTERVAL):
    for line in gen.lines(level):
        if len(line) < 4: continue
        m = np.column_stack([line[:, 0] * KX, line[:, 1] * KY])
        geom = shapely.LineString(m)
        closed = np.allclose(m[0], m[-1])
        if geom.length < (140 if closed else 60): continue     # drop speckle
        geom = geom.simplify(1.2)
        c = np.asarray(geom.coords)
        flat = np.round(np.column_stack([c[:, 0] / KX, c[:, 1] / KY])).astype(int).ravel().tolist()
        rows.append([level, flat]); npts += len(c)
with open(f"{OUT}/contours.json", "w") as fh:
    fh.write("[\n" + ",\n".join(json.dumps(r, separators=(",", ":")) for r in rows) + "\n]\n")
print("contour lines", len(rows), "points", npts, "levels", lo, hi)
json.dump({"width": W, "height": H, "offset": OFFSET, "step": STEP, "units": "feet", "datum": "NAVD88",
           "low": round(float(q[2]), 1), "high": round(float(q[8]), 1), "min": round(float(q[0]), 1), "max": round(float(q[10]), 1),
           "contourInterval": INTERVAL, "indexInterval": INDEX,
           "check": int(v.astype(np.uint64).sum() % 2**32),     # the page compares this with what its browser decoded
           "source": "USGS 3DEP 1 m DEM, project TX_Houston_B24, lidar flown Feb 2024 to Jan 2025"},
          open(f"{OUT}/terrain.json", "w"), indent=1)

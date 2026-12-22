# Houston utility map

Two map viewers for City of Houston utility records, built as an alternative to the city's GIMS / GeoLink viewer.
Both are plain HTML, CSS and JavaScript. There is no build step and no map library.

**Live site: https://lbonil3.github.io/houston-utility-map/** It opens the 3D map, and each map links to the other.

This is an independent project, not a City of Houston service.

| Folder | What it is |
| --- | --- |
| `utility-map/` | The flat map. Water, sewer and storm drain lines, property lots, terrain shading with 1 ft contours, and a site report for any lot (nearest mains, ground, flood zone, easements, work nearby) that can be saved as a PDF. Drawn on a 2D canvas. |
| `utility-map-3d/` | The 3D map. Raised terrain, 12,575 buildings at their lidar heights, roads, a see-through underground view, rides along a pipe, saved and recent places, and the same site report. Drawn with its own WebGL2 renderer. |

## Run it

Each folder is a complete page. Serve it over HTTP, because the pages load JavaScript modules and data files:

```
cd utility-map-3d        # or utility-map
python3 -m http.server 8000
```

Then open http://localhost:8000. The 3D map needs a browser with WebGL2.

The website is served by GitHub Pages straight from the `main` branch. `index.html` at the top sends visitors to the 3D map,
and `.nojekyll` tells Pages to serve the files as they are.

Both pages also run as Claude artifacts. There the site report's Save PDF goes through the artifact's download permission,
and the links between the two maps stay hidden because each map is a page of its own. On a regular website the PDF is saved
with the browser's own download.
Fonts (Barlow, IBM Plex Mono) come from Google Fonts and fall back to system fonts when that is unreachable.

## The data

The maps show a saved copy of the records, not a live feed.

- Saved on 2026-12-21 (buildings on 2026-12-22).
- Area: longitude -95.40 to -95.35, latitude 29.735 to 29.770. That is Downtown, Midtown and part of Montrose.
- Water and sewer: City of Houston `HW/WaterUNPublic` and `HW/WastewaterUNPublic`.
- Storm drains: `TDO/StormwaterUtilities`.
- Streets and property lots: `DIR/LandbaseandRoads_gx`. Lots are HCAD parcels, tax year 2024.
- Site report layers (FEMA flood zones, easements, closure permits, capital projects, districts): listed in `utility-map/tools/fetch_site.py`.
- Buildings: `EMC/BuildingFootprints_Inspections`, the city's copy of the H-GAC 2018 lidar building models.
- Ground elevation: USGS 3DEP 1 m lidar DEM, project TX_Houston_B24.

The city servers are at `geogimstest.houstontx.gov` and `geogimsms.houstontx.gov` and answer without a login.

Owner names, mailing addresses and appraised values are in the parcel source and are deliberately not read or stored here.

`utility-map-3d/data/` holds its own copy of the flat map's data files plus `buildings.json`, so that each folder runs on its own.

## Rebuilding the data

The scripts are Python 3. Some need `shapely`, `numpy`, `rasterio`, `Pillow` and `contourpy`.

| Script | What it does |
| --- | --- |
| `utility-map/tools/build_data.py RAW OUT` | Packs raw ArcGIS JSON for pipes, streets and lots into the `data/` files. |
| `utility-map/tools/build_terrain.py OUT TILE.tif ...` | Builds `elevation.png`, `contours.json` and `terrain.json` from USGS DEM tiles. |
| `utility-map/tools/fetch_site.py RAW` | Pulls the site report layers. |
| `utility-map/tools/build_site.py RAW1 RAW2 OUT` | Packs them into `site.json` and `lotinfo.json`. |
| `utility-map/tools/fetch_3d.py RAW` | Pulls building footprints with heights. |
| `utility-map-3d/tools/build_buildings.py RAW OUT` | Packs them into `buildings.json`. |

The script that made the very first raw pull (pipes, streets, lots) was not kept. The layers it read are named in
`data/meta.json`, and the fields it needs are the ones `build_data.py` reads.

## Known limits

- Only the sample area is covered, and lots near its edge may have closer pipes just outside the saved copy. The site report says so for those lots.
- Buildings are 2018 blocks with flat roofs. Newer buildings are missing.
- Road widths are assumed from the road class. Elevated freeways are drawn on the ground.
- In the underground view, pipe depths are for illustration only and pipe sizes are enlarged. The city's depth records were not reliable enough to draw.
- Saved and recent places in the 3D map live in the browser's local storage.
- Both maps were tested in headless Chrome with software rendering, at phone and desktop sizes, in light and dark themes. Neither has been tested on a real phone.

## Third-party code

`utility-map-3d/earcut.js` is [earcut](https://github.com/mapbox/earcut) 3.0.1 by Mapbox, ISC License, unchanged apart from a two-line header.

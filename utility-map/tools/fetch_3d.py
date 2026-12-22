"""Pull the extra layers the 3D map needs for the sample area: building footprints with heights.
Usage: python3 fetch_3d.py RAW_DIR
Buildings: City of Houston copy of the H-GAC lidar building models (height and base elevation in metres)."""
import sys, json, urllib.request, urllib.parse, time
BBOX = '-95.403,29.7325,-95.347,29.7725'
LAYERS = {
    'building': ('https://geogimsms.houstontx.gov/arcgis/rest/services/EMC/BuildingFootprints_Inspections/MapServer/0', 'OBJECTID,BLDGHEIGHT,EAVEHEIGHT,ROOFFORM,BASEELEV,GeomType,HGAC_Parcel_Number'),
}
def get(u, tries=4):
    for i in range(tries):
        try:
            with urllib.request.urlopen(u, timeout=120) as r: return json.load(r)
        except Exception as e:
            if i == tries - 1: raise
            time.sleep(3 * (i + 1))
def pull(name, url, fields):
    q = {'where': '1=1', 'geometry': BBOX, 'geometryType': 'esriGeometryEnvelope', 'inSR': '4326', 'spatialRel': 'esriSpatialRelIntersects',
         'returnIdsOnly': 'true', 'f': 'json'}
    ids = sorted(get(url + '/query?' + urllib.parse.urlencode(q))['objectIds'])
    out = []
    for i in range(0, len(ids), 400):
        body = urllib.parse.urlencode({'objectIds': ','.join(map(str, ids[i:i + 400])), 'outFields': fields, 'outSR': '4326', 'geometryPrecision': '7', 'f': 'json'}).encode()
        req = urllib.request.Request(url + '/query', data=body)
        for t in range(4):
            try:
                with urllib.request.urlopen(req, timeout=180) as r: d = json.load(r)
                if 'features' not in d: raise RuntimeError(str(d)[:200])
                break
            except Exception as e:
                if t == 3: raise
                time.sleep(4 * (t + 1))
        out += d['features']
        print(name, len(out), '/', len(ids), file=sys.stderr)
    return out
if __name__ == '__main__':
    raw = sys.argv[1]
    for name, (url, fields) in LAYERS.items():
        feats = pull(name, url, fields)
        json.dump(feats, open(f'{raw}/{name}.json', 'w'))
        print(name, len(feats), 'features')

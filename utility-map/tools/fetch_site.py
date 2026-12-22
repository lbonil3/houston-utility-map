"""Pull the extra City of Houston layers the site report uses (flood zones, easements, permits, capital projects,
districts, extra parcel fields) for the sample area, one raw JSON file per layer.
Usage: python3 fetch_site.py RAW_DIR [layer names]
The servers answer without a login. Each request returns at most 2,000 records, so every layer is paged."""
import json, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

RAW = sys.argv[1]
T = "https://geogimstest.houstontx.gov/arcgis/rest/services/"
M = "https://geogimsms.houstontx.gov/arcgis/rest/services/"
# a little wider than the sample area, so lots near the edge still see what is just outside it
BB = "-95.403,29.7325,-95.347,29.7725"

CIP = {2: "Active|Street and traffic", 4: "Active|Asphalt overlay", 5: "Active|Concrete panel replacement", 6: "Active|Sidewalk",
       7: "Active|Stormwater", 8: "Active|Wastewater", 9: "Active|Water", 10: "Active|Interagency", 12: "Active|Street and drainage operations",
       16: "Completed|Street and traffic", 20: "Completed|Asphalt overlay", 23: "Completed|Concrete panel replacement", 26: "Completed|Sidewalk",
       29: "Completed|Stormwater", 32: "Completed|Wastewater", 35: "Completed|Water", 38: "Completed|Interagency",
       49: "Programmed|Street and traffic", 51: "Programmed|Asphalt overlay", 52: "Programmed|Concrete panel replacement", 53: "Programmed|Sidewalk",
       54: "Programmed|Stormwater", 55: "Programmed|Wastewater", 56: "Programmed|Water", 57: "Programmed|Interagency",
       61: "Programmed|Local street asphalt", 62: "Programmed|Local street concrete"}

LAYERS = {
    "flood_zone": (M + "HPC/Flood_Management_gx/MapServer/12", "FLD_ZONE,ZONE_SUBTY,SFHA_TF,STATIC_BFE,V_DATUM,DFIRM_ID", True),
    "flood_bfe": (M + "HPC/Flood_Management_gx/MapServer/0", "ELEV,V_DATUM", True),
    "flood_lomr": (M + "HPC/Flood_Management_gx/MapServer/10", "*", True),
    "flood_panel": (M + "HPC/Flood_Management_gx/MapServer/11", "*", False),
    "ease_storm": (T + "TDO/NonUN_StormwaterUtilities/MapServer/6", "FACILITYID,TYPE,WIDTH,OWNEDBY,MAINTBY,Address", True),   # the copy in StormwaterUtilities returns no shapes
    "ease_sanitary_pt": (T + "CIP/SurveyParcel_gx/MapServer/5", "*", True),
    "ease_stormsewer": (T + "CIP/SurveyParcel_gx/MapServer/6", "*", True),
    "ease_row": (T + "CIP/SurveyParcel_gx/MapServer/7", "*", True),
    "ease_utility": (T + "CIP/SurveyParcel_gx/MapServer/8", "*", True),
    "ease_water": (T + "CIP/SurveyParcel_gx/MapServer/9", "*", True),
    "ease_meter_pt": (T + "CIP/SurveyParcel_gx/MapServer/10", "*", True),
    "permit_cut": (T + "HPC/Permits_gx/MapServer/4", "PERMITNUMBER,SUBMITDATE,ISSUEDDATE,PERMITSTATUS,EXCAVATIONMETHOD,EXCSTARTDATE,EXCSTOPDATE,PERMITTYPENAME,COMPANYNAME,OWNER,EXCAVATIONADDRESS,EXCAVPURPOSE,FACILMAINTDESC", True),
    "permit_mobility": (T + "HPC/Permits_gx/MapServer/1", "PERMITNUMBER,PERMITTYPE,PERMITSTATUS,COMPANYNAME,STREETNAME,STARTINGBLOCK,ENDINGBLOCK,SIDEOFSTREET,LANESBLOCKED,DATEFROM,DATETO,ISSUEDDATE,SW_OBSTRUCTION,DAILYORCONTINUOUS", True),
    "council": (M + "DIR/ReferenceAndBoundaries_gx/MapServer/33", "DISTRICT,MEMBER", True),
    "superneighborhood": (M + "DIR/ReferenceAndBoundaries_gx/MapServer/31", "SNBNAME,POLYID", True),
    "historic": (M + "DIR/ReferenceAndBoundaries_gx/MapServer/18", "NAME,HISTORIC,DATE_EST", True),
    "minlot": (M + "DIR/ReferenceAndBoundaries_gx/MapServer/16", "ORDINANCE,LOTSIZE,STARTDATE", True),
    "buildline": (M + "DIR/ReferenceAndBoundaries_gx/MapServer/17", "*", True),
    "cbd": (M + "DIR/ReferenceAndBoundaries_gx/MapServer/25", "*", True),
    "watershed": (M + "DIR/WaterSheds_gx/MapServer/0", "WTSHNAME", True),
    "parcel_info": (T + "DIR/LandbaseandRoads_gx/MapServer/6", "HCAD_NUM,Site_addr_3,Total_Land_Area,Total_Building_Area,Legal_Dscr_1,Legal_Dscr_2,Legal_Dscr_3,Legal_Dscr_4,Key_Map,School_dist,State_Class", False),
}
for lid, label in CIP.items():
    LAYERS[f"cip_{lid}"] = (T + f"CIP/CIPProgramming_gx/MapServer/{lid}", "CIP_NO,PROJ_NO,PRO_TYPE,PRO_DESC,STAGE,CONST_STAR,CONST_END,MOD_DATE", True)


def get(url, params):
    last = None
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url + "?" + urllib.parse.urlencode(params), timeout=90) as r:
                d = json.load(r)
            if "error" not in d: return d
            last = d["error"]
        except Exception as e:
            last = str(e)
        time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"{url}: {last}")


def pull(name):
    try: return _pull(name)
    except RuntimeError as e: return name, f"FAILED, skipped ({e})"       # a few city layers refuse queries; the build copes without them


def _pull(name):
    url, fields, geom = LAYERS[name]
    meta = get(url, {"f": "json"})
    oid = next((f["name"] for f in meta["fields"] if f["type"] == "esriFieldTypeOID"), "OBJECTID")
    base = dict(where="1=1", geometry=BB, geometryType="esriGeometryEnvelope", inSR=4326, spatialRel="esriSpatialRelIntersects",
                outFields=fields, outSR=4326, geometryPrecision=6, returnGeometry=str(geom).lower(), orderByFields=oid, f="json")
    out, off, size = [], 0, 1000
    while True:
        d = get(url + "/query", {**base, "resultOffset": off, "resultRecordCount": size})
        fs = d.get("features", [])
        out.extend(fs)
        if len(fs) < size and not d.get("exceededTransferLimit"): break
        off += len(fs)
        if not fs: break
    json.dump(out, open(f"{RAW}/{name}.json", "w"))
    return name, len(out)


if __name__ == "__main__":
    only = sys.argv[2:] or list(LAYERS)          # optional: names of the layers to pull again
    with ThreadPoolExecutor(6) as ex:
        for name, n in ex.map(pull, only):
            print(f"{name:20s} {n}", flush=True)
    json.dump({"cip_layers": CIP, "bbox": BB, "fetched": time.strftime("%Y-%m-%d")}, open(f"{RAW}/site_meta.json", "w"))

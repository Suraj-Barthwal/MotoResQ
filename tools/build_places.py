"""Turn an Overpass export of named places into the search file the server loads.

Usage: python -I tools/build_places.py places.json server/data/dehradun.places.tsv
Columns: name, kind, latitude, longitude. The query is at the bottom. Map data (c) OpenStreetMap contributors, ODbL.
"""
import json
import sys

KEYS = ("place", "railway", "amenity", "shop", "tourism", "leisure", "historic", "junction")
AREAS = {"suburb", "neighbourhood", "quarter", "village", "hamlet", "locality", "town"}


def main(src, dst):
    with open(src, encoding="utf-8") as f:
        elements = json.load(f)["elements"]
    rows, seen = [], set()
    for e in elements:
        t, at = e["tags"], e.get("center", e)
        name = " ".join((t.get("name:en") or t["name"]).split())[:120]
        if name.isupper() and " " in name:
            name = name.title()
        key = next((k for k in KEYS if k in t), None)
        if not name or not key or "lat" not in at:
            continue
        kind = "area" if t[key] in AREAS else "junction" if key == "junction" else t[key]
        kind = {"yes": key, "place_of_worship": "worship"}.get(kind, kind)
        near = (name.lower(), round(at["lat"], 2), round(at["lon"], 2))  # the same place mapped twice
        if near not in seen:
            seen.add(near)
            rows.append((name, kind, f"{at['lat']:.6f}", f"{at['lon']:.6f}"))
    rows.sort()
    with open(dst, "w", encoding="utf-8", newline="\n") as f:
        f.writelines("\t".join(r) + "\n" for r in rows)
    print(len(rows), "places")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])

OVERPASS_QUERY = """
[out:json][timeout:60][bbox:30.22,77.90,30.44,78.16];
(nwr[place~"^(suburb|neighbourhood|quarter|village|hamlet|locality|town)$"][name];
 nwr[amenity~"^(hospital|bus_station|college|university|school|marketplace|police|fuel|bank|cinema|place_of_worship|townhall|courthouse|post_office)$"][name];
 nwr[shop~"^(mall|supermarket)$"][name]; nwr[tourism~"^(attraction|museum|hotel|viewpoint)$"][name];
 nwr[railway=station][name]; nwr[leisure~"^(park|stadium)$"][name]; nwr[historic][name]; nwr[highway=motorway_junction][name];
 nwr[junction][name];);
out tags center;
"""

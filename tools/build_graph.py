"""Turn an Overpass road export into the compact graph the server loads.

Usage: python -I tools/build_graph.py roads.json server/data/dehradun.graph
The Overpass query used is at the bottom of this file, so you can regenerate the map or cover another city.
Map data (c) OpenStreetMap contributors, ODbL.
"""
import json
import math
import struct
import sys

# Order must match kSpeed in server/src/routing/graph.cpp.
CLASSES = ["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street", "service"]
MAX_SEGMENT_M = 60  # long straight segments are split so pins snap close to where they are


def dist(a, b):
    k = math.cos(math.radians((a[0] + b[0]) / 2))
    return math.hypot(b[0] - a[0], (b[1] - a[1]) * k) * 111195


def largest_component(n, edges):
    """Largest strongly connected component (iterative Kosaraju), so every node can reach every other."""
    out, inn = [[] for _ in range(n)], [[] for _ in range(n)]
    for a, b, _, _, oneway in edges:
        out[a].append(b)
        inn[b].append(a)
        if not oneway:
            out[b].append(a)
            inn[a].append(b)
    seen, order = [False] * n, []
    for s in range(n):
        if seen[s]:
            continue
        seen[s] = True
        stack = [(s, 0)]
        while stack:
            v, i = stack.pop()
            if i < len(out[v]):
                stack.append((v, i + 1))
                w = out[v][i]
                if not seen[w]:
                    seen[w] = True
                    stack.append((w, 0))
            else:
                order.append(v)
    comp, best = [-1] * n, (0, -1)
    for c, s in enumerate(reversed(order)):
        if comp[s] >= 0:
            continue
        comp[s], stack, size = c, [s], 0
        while stack:
            v = stack.pop()
            size += 1
            for w in inn[v]:
                if comp[w] < 0:
                    comp[w] = c
                    stack.append(w)
        best = max(best, (size, c))
    return [c == best[1] for c in comp]


def main(src, dst):
    with open(src, encoding="utf-8") as f:
        ways = [e for e in json.load(f)["elements"] if e["type"] == "way" and "geometry" in e]
    index, nodes, names, name_ids, edges = {}, [], [""], {"": 0}, []

    def add_node(key, pos):
        if key not in index:
            index[key] = len(nodes)
            nodes.append(pos)
        return index[key]

    for w in ways:
        t = w["tags"]
        cls = CLASSES.index(t["highway"].replace("_link", ""))
        name = (t.get("name:en") or t.get("name") or t.get("ref") or "").strip()[:120]
        if name not in name_ids:
            name_ids[name] = len(names)
            names.append(name)
        ow = t.get("oneway", "yes" if t.get("junction") == "roundabout" or t["highway"] == "motorway" else "no")
        refs, geo = w["nodes"], [(g["lat"], g["lon"]) for g in w["geometry"]]
        if ow in ("-1", "reverse"):
            refs, geo = refs[::-1], geo[::-1]
        oneway = int(ow in ("yes", "true", "1", "-1", "reverse"))
        for i in range(1, len(refs)):
            a, b = geo[i - 1], geo[i]
            prev = add_node(refs[i - 1], a)
            parts = max(1, math.ceil(dist(a, b) / MAX_SEGMENT_M))
            for k in range(1, parts):
                f = k / parts
                mid = add_node((w["id"], i, k), (a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])))
                edges.append((prev, mid, name_ids[name], cls, oneway))
                prev = mid
            edges.append((prev, add_node(refs[i], b), name_ids[name], cls, oneway))

    keep = largest_component(len(nodes), edges)
    remap, kept = {}, []
    for i, k in enumerate(keep):
        if k:
            remap[i] = len(kept)
            kept.append(nodes[i])
    edges = [e for e in edges if keep[e[0]] and keep[e[1]] and e[0] != e[1]]
    used = sorted({e[2] for e in edges} | {0})
    name_map = {old: new for new, old in enumerate(used)}
    with open(dst, "wb") as f:
        f.write(b"MRG1" + struct.pack("<III", len(kept), len(edges), len(used)))
        for lat, lng in kept:
            f.write(struct.pack("<ii", round(lat * 1e6), round(lng * 1e6)))
        for a, b, n, c, o in edges:
            f.write(struct.pack("<IIHBB", remap[a], remap[b], name_map[n], c, o))
        for old in used:
            raw = names[old].encode("utf-8")
            f.write(struct.pack("<H", len(raw)) + raw)
    print(f"{len(ways)} ways -> {len(kept)} of {len(nodes)} nodes, {len(edges)} edges, {len(used) - 1} named roads")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])

OVERPASS_QUERY = """
[out:json][timeout:170][bbox:30.22,77.90,30.44,78.16];
way[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|service)$"][access!~"^(private|no)$"];
out body geom;
"""

#include "graph.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <fstream>
#include <functional>
#include <limits>
#include <queue>



namespace {
const double kPi = 3.14159265358979323846;
const double kEarth = 6371000.0;
const double kCell = 0.0025;       // grid cell, about 270 m
const double kOffRoadMps = 4.0;    // last few metres between the road and the pin

// Typical city driving speeds in km/h by road class (index matches tools/build_graph.py).
const double kSpeed[] = {50, 45, 38, 32, 28, 24, 18, 12, 12};
const int kClasses = sizeof kSpeed / sizeof kSpeed[0];
const double kMaxMps = 50 / 3.6;

double rad(double d) { return d * kPi / 180.0; }

std::string lower(std::string s) {
    for (size_t i = 0; i < s.size(); i++) if (s[i] >= 'A' && s[i] <= 'Z') s[i] += 32;
    return s;
}
}  // namespace

double haversine_m(Pt a, Pt b) {
    double dlat = rad(b.lat - a.lat), dlng = rad(b.lng - a.lng);
    double h = sin(dlat / 2) * sin(dlat / 2) + cos(rad(a.lat)) * cos(rad(b.lat)) * sin(dlng / 2) * sin(dlng / 2);
    return 2 * kEarth * atan2(sqrt(h), sqrt(1 - h));
}

double bearing_deg(Pt a, Pt b) {
    double x = (b.lng - a.lng) * cos(rad((a.lat + b.lat) / 2)), y = b.lat - a.lat;
    double d = atan2(x, y) * 180 / kPi;
    return d < 0 ? d + 360 : d;
}

void Route::append(const Route& n) {
    if (!n.ok) { ok = false; return; }
    double s0 = total_s(), m0 = total_m();
    for (size_t i = pts.empty() ? 0 : 1; i < n.pts.size(); i++) {
        pts.push_back(n.pts[i]);
        secs.push_back(s0 + n.secs[i]);
        metres.push_back(m0 + n.metres[i]);
    }
    steps.insert(steps.end(), n.steps.begin(), n.steps.end());
    explored += n.explored;
    search_ms += n.search_ms;
}

Pt Route::at(double t, double* heading, double* left) const {
    if (pts.empty()) return Pt();
    size_t i = std::upper_bound(secs.begin(), secs.end(), t) - secs.begin();
    if (i >= pts.size()) i = pts.size() - 1;
    if (i == 0) i = pts.size() > 1 ? 1 : 0;
    if (i == 0) { if (left) *left = 0; return pts[0]; }
    double span = secs[i] - secs[i - 1];
    double f = span > 0 ? (t - secs[i - 1]) / span : 1;
    f = std::max(0.0, std::min(1.0, f));
    if (heading && haversine_m(pts[i - 1], pts[i]) > 0.5) *heading = bearing_deg(pts[i - 1], pts[i]);
    if (left) *left = total_m() - (metres[i - 1] + f * (metres[i] - metres[i - 1]));
    return Pt(pts[i - 1].lat + f * (pts[i].lat - pts[i - 1].lat), pts[i - 1].lng + f * (pts[i].lng - pts[i - 1].lng));
}

double Route::project(Pt p, double from_s, double to_s, double* at_s) const {
    double best = std::numeric_limits<double>::max();
    double k = cos(rad(p.lat));
    for (size_t i = 1; i < pts.size(); i++) {
        if (secs[i] < from_s || secs[i - 1] > to_s) continue;
        double ax = (pts[i - 1].lng - p.lng) * k, ay = pts[i - 1].lat - p.lat;
        double dx = (pts[i].lng - pts[i - 1].lng) * k, dy = pts[i].lat - pts[i - 1].lat;
        double l2 = dx * dx + dy * dy;
        double f = l2 > 0 ? -(ax * dx + ay * dy) / l2 : 0;
        f = std::max(0.0, std::min(1.0, f));
        // Only the part inside the window counts, so the distance belongs to the point that is returned.
        if (double took = secs[i] - secs[i - 1]; took > 0) f = std::min(std::max(f, (from_s - secs[i - 1]) / took), std::max(0.0, std::min(1.0, (to_s - secs[i - 1]) / took)));
        double ex = ax + f * dx, ey = ay + f * dy;
        double d = sqrt(ex * ex + ey * ey) * kPi / 180 * kEarth;
        // Slightly prefer the earlier match so a route that doubles back does not skip ahead.
        if (d < best - 5) {
            best = d;
            if (at_s) *at_s = std::max(from_s, secs[i - 1] + f * (secs[i] - secs[i - 1]));
        }
    }
    return best;
}

bool RoadGraph::load(const std::string& path, std::string& err) {
    std::ifstream f(path.c_str(), std::ios::binary);
    if (!f) { err = "cannot open " + path; return false; }
    std::string raw((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
    const char* p = raw.data();
    const char* end = p + raw.size();
    auto get = [&](void* out, size_t n) {
        if (static_cast<size_t>(end - p) < n) return false;
        memcpy(out, p, n);
        p += n;
        return true;
    };
    char magic[4];
    uint32_t nn, ne, nm;
    if (!get(magic, 4) || memcmp(magic, "MRG1", 4) != 0 || !get(&nn, 4) || !get(&ne, 4) || !get(&nm, 4) || !nn) {
        err = path + " is not a MotoResQ road file";
        return false;
    }
    err = path + " is truncated or damaged";
    if (raw.size() < 16 + size_t(nn) * 8 + size_t(ne) * 12) return false;
    nodes_.resize(nn);
    lo_ = Pt(90, 180);
    hi_ = Pt(-90, -180);
    for (uint32_t i = 0; i < nn; i++) {
        int32_t v[2];
        get(v, 8);
        nodes_[i] = Pt(v[0] / 1e6, v[1] / 1e6);
        lo_.lat = std::min(lo_.lat, nodes_[i].lat); lo_.lng = std::min(lo_.lng, nodes_[i].lng);
        hi_.lat = std::max(hi_.lat, nodes_[i].lat); hi_.lng = std::max(hi_.lng, nodes_[i].lng);
    }
    struct Raw { uint32_t a, b; uint16_t name; uint8_t cls, oneway; };
    std::vector<Raw> es(ne);
    first_.assign(nn + 1, 0);
    for (auto& e : es) {
        get(&e.a, 4); get(&e.b, 4); get(&e.name, 2); get(&e.cls, 1); get(&e.oneway, 1);
        if (e.a >= nn || e.b >= nn || e.cls >= kClasses || e.name >= nm) return false;
        first_[e.a + 1]++;
        if (!e.oneway) first_[e.b + 1]++;
    }
    for (uint32_t i = 0; i < nn; i++) first_[i + 1] += first_[i];
    size_t total = first_[nn];
    to_.resize(total); len_.resize(total); time_.resize(total); name_.resize(total);
    std::vector<uint32_t> at(first_.begin(), first_.end() - 1);
    std::vector<std::pair<Pt, int>> centre(nm, std::make_pair(Pt(), 0));
    for (auto& e : es) {
        float len = static_cast<float>(haversine_m(nodes_[e.a], nodes_[e.b]));
        float t = static_cast<float>(len / (kSpeed[e.cls] / 3.6));
        auto put = [&](uint32_t a, uint32_t b) {
            uint32_t i = at[a]++;
            to_[i] = b; len_[i] = len; time_[i] = t; name_[i] = e.name;
        };
        put(e.a, e.b);
        if (!e.oneway) put(e.b, e.a);
        centre[e.name].first.lat += nodes_[e.a].lat;
        centre[e.name].first.lng += nodes_[e.a].lng;
        centre[e.name].second++;
    }
    names_.resize(nm);
    for (auto& n : names_) {
        uint16_t l;
        if (!get(&l, 2) || end - p < l) return false;
        n.assign(p, l);
        p += l;
    }
    // Representative point per road: the node on that road closest to its centroid.
    name_pos_.assign(nm, Pt());
    std::vector<double> best(nm, 1e18);
    for (auto& e : es) {
        Pt c(centre[e.name].first.lat / centre[e.name].second, centre[e.name].first.lng / centre[e.name].second);
        double dx = nodes_[e.a].lng - c.lng, dy = nodes_[e.a].lat - c.lat, d = dx * dx + dy * dy;
        if (d < best[e.name]) { best[e.name] = d; name_pos_[e.name] = nodes_[e.a]; }
    }
    rows_ = static_cast<int>((hi_.lat - lo_.lat) / kCell) + 1;
    cols_ = static_cast<int>((hi_.lng - lo_.lng) / kCell) + 1;
    cell_first_.assign(size_t(rows_) * cols_ + 1, 0);
    for (auto& n : nodes_) cell_first_[cell(n) + 1]++;
    for (size_t i = 1; i < cell_first_.size(); i++) cell_first_[i] += cell_first_[i - 1];
    cell_nodes_.resize(nn);
    std::vector<uint32_t> fill(cell_first_.begin(), cell_first_.end() - 1);
    for (uint32_t i = 0; i < nn; i++) cell_nodes_[fill[cell(nodes_[i])]++] = i;
    err.clear();
    return true;
}

bool RoadGraph::covers(Pt p) const {
    const double m = 0.005;
    return p.lat >= lo_.lat - m && p.lat <= hi_.lat + m && p.lng >= lo_.lng - m && p.lng <= hi_.lng + m;
}

size_t RoadGraph::cell(Pt p) const {
    int r = static_cast<int>((p.lat - lo_.lat) / kCell), c = static_cast<int>((p.lng - lo_.lng) / kCell);
    r = std::max(0, std::min(rows_ - 1, r));
    c = std::max(0, std::min(cols_ - 1, c));
    return size_t(r) * cols_ + c;
}

int RoadGraph::nearest_node(Pt p) const {
    size_t home = cell(p);
    int r0 = static_cast<int>(home / cols_), c0 = static_cast<int>(home % cols_);
    int best = -1;
    double bd = 1e18;
    // Search outward ring by ring, plus one more ring after the first hit.
    int stop = std::max(rows_, cols_);
    for (int ring = 0; ring <= stop; ring++) {
        for (int r = std::max(0, r0 - ring); r <= std::min(rows_ - 1, r0 + ring); r++)
            for (int c = std::max(0, c0 - ring); c <= std::min(cols_ - 1, c0 + ring); c++) {
                if (std::max(std::abs(r - r0), std::abs(c - c0)) != ring) continue;
                size_t k = size_t(r) * cols_ + c;
                for (uint32_t i = cell_first_[k]; i < cell_first_[k + 1]; i++) {
                    double d = haversine_m(p, nodes_[cell_nodes_[i]]);
                    if (d < bd) { bd = d; best = cell_nodes_[i]; }
                }
            }
        if (best >= 0 && stop > ring + 1) stop = ring + 1;
    }
    return best;
}

Pt RoadGraph::snap(Pt p) const { return nodes_[nearest_node(p)]; }

std::string RoadGraph::nearest_road(Pt p) const {
    size_t home = cell(p);
    int r0 = static_cast<int>(home / cols_), c0 = static_cast<int>(home % cols_);
    double bd = 1e18;
    uint16_t best = 0;
    for (int r = std::max(0, r0 - 2); r <= std::min(rows_ - 1, r0 + 2); r++)
        for (int c = std::max(0, c0 - 2); c <= std::min(cols_ - 1, c0 + 2); c++) {
            size_t k = size_t(r) * cols_ + c;
            for (uint32_t i = cell_first_[k]; i < cell_first_[k + 1]; i++) {
                uint32_t n = cell_nodes_[i];
                for (uint32_t e = first_[n]; e < first_[n + 1]; e++) {
                    if (!name_[e]) continue;
                    double d = haversine_m(p, nodes_[n]);
                    if (d < bd) { bd = d; best = name_[e]; }
                }
            }
        }
    return names_[best];
}

std::vector<Place> RoadGraph::search_roads(const std::string& q, size_t limit) const {
    std::string needle = lower(q);
    std::vector<std::pair<int, size_t>> hits;
    for (size_t i = 1; i < names_.size(); i++) {
        size_t at = lower(names_[i]).find(needle);
        if (at == std::string::npos) continue;
        bool word_start = at == 0 || names_[i][at - 1] == ' ';
        hits.push_back(std::make_pair((at == 0 ? 0 : word_start ? 1000 : 2000) + static_cast<int>(names_[i].size()), i));
    }
    std::sort(hits.begin(), hits.end());
    std::vector<Place> out;
    for (size_t i = 0; i < hits.size() && i < limit; i++) {
        Place p = {names_[hits[i].second], name_pos_[hits[i].second]};
        out.push_back(p);
    }
    return out;
}

Route RoadGraph::route(Pt from, Pt to, double factor, bool use_h, std::vector<Pt>* trace) const {
    auto t0 = std::chrono::steady_clock::now();
    Route out;
    int src = nearest_node(from), dst = nearest_node(to);
    if (src < 0 || dst < 0) return out;

    // g: best known travel time from the source. f = g + h, where h is the straight-line time at the
    // fastest speed in the network. h never overestimates, so the first time dst is popped is optimal.
    const float inf = std::numeric_limits<float>::max();
    std::vector<float> g(nodes_.size(), inf);
    std::vector<int32_t> via(nodes_.size(), -1);  // edge used to reach each node
    std::vector<int32_t> prev(nodes_.size(), -1);
    std::vector<char> closed(nodes_.size(), 0);
    Pt goal = nodes_[dst];
    // Shrink h very slightly so float rounding cannot make it inadmissible.
    auto h = [&](uint32_t n) {
        return use_h ? static_cast<float>(haversine_m(nodes_[n], goal) / kMaxMps * 0.9999) : 0.0f;
    };
    typedef std::pair<float, uint32_t> Entry;
    std::priority_queue<Entry, std::vector<Entry>, std::greater<Entry>> open;
    g[src] = 0;
    open.push(Entry(h(src), src));
    while (!open.empty()) {
        uint32_t n = open.top().second;
        open.pop();
        if (closed[n]) continue;
        closed[n] = 1;
        out.explored++;
        if (trace) trace->push_back(nodes_[n]);
        if (static_cast<int>(n) == dst) break;
        for (uint32_t e = first_[n]; e < first_[n + 1]; e++) {
            uint32_t m = to_[e];
            float ng = g[n] + time_[e];
            if (closed[m] || ng >= g[m]) continue;
            g[m] = ng;
            prev[m] = static_cast<int32_t>(n);
            via[m] = static_cast<int32_t>(e);
            open.push(Entry(ng + h(m), m));
        }
    }
    if (!closed[dst]) return out;

    std::vector<uint32_t> path;
    for (int n = dst; n >= 0; n = prev[n]) path.push_back(static_cast<uint32_t>(n));
    std::reverse(path.begin(), path.end());

    double s = 0, m = 0;
    auto add = [&](Pt p, double ds, double dm) {
        s += ds; m += dm;
        out.pts.push_back(p); out.secs.push_back(s); out.metres.push_back(m);
    };
    add(from, 0, 0);
    double gap = haversine_m(from, nodes_[src]);
    add(nodes_[src], gap / kOffRoadMps, gap);
    int last_name = -1;
    for (size_t i = 1; i < path.size(); i++) {
        int32_t e = via[path[i]];
        add(nodes_[path[i]], time_[e] / factor, len_[e]);
        if (name_[e] != last_name) {
            Step st;
            st.turn = "start";
            if (i > 1) {
                double d = bearing_deg(nodes_[path[i - 1]], nodes_[path[i]]) - bearing_deg(nodes_[path[i - 2]], nodes_[path[i - 1]]);
                while (d > 180) d -= 360;
                while (d < -180) d += 360;
                st.turn = d > 35 ? "right" : d < -35 ? "left" : "straight";
            }
            st.road = names_[name_[e]];
            st.meters = 0;
            out.steps.push_back(st);
            last_name = name_[e];
        }
        out.steps.back().meters += len_[e];
    }
    gap = haversine_m(nodes_[dst], to);
    add(to, gap / kOffRoadMps, gap);
    Step fin = {"arrive", "", gap};
    out.steps.push_back(fin);
    out.ok = true;
    out.search_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    return out;
}

#include "routing/city.hpp"

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <stdexcept>

namespace {
std::string lower(std::string s) {
    for (char& c : s) if (c >= 'A' && c <= 'Z') c += 32;
    return s;
}

// 0 starts with the text, 1 a later word does, 2 contains it, -1 no match.
int match(const std::string& name, const std::string& needle) {
    std::string n = lower(name);
    size_t at = n.find(needle);
    if (at == std::string::npos) return -1;
    if (at == 0) return 0;
    for (; at != std::string::npos; at = n.find(needle, at + 1)) if (n[at - 1] == ' ') return 1;
    return 2;
}
}  // namespace

std::unique_ptr<City> City::load(const std::string& dir, const std::string& id, std::string& err) {
    auto c = std::make_unique<City>();
    c->id = id;
    if (!c->graph.load(dir + "/" + id + ".graph", err)) return nullptr;
    std::ifstream f(dir + "/" + id + ".places.tsv", std::ios::binary);
    if (!f) { err = "missing " + id + ".places.tsv"; return nullptr; }
    std::string line;
    while (std::getline(f, line)) {
        std::istringstream in(line);
        NamedPlace p;
        std::string lat, lng;
        if (!std::getline(in, p.name, '\t') || !std::getline(in, p.kind, '\t') || !std::getline(in, lat, '\t') || !std::getline(in, lng)) {
            err = "bad line in " + id + ".places.tsv: " + line;
            return nullptr;
        }
        p.pos = Pt(std::stod(lat), std::stod(lng));
        c->places_.push_back(std::move(p));
    }
    return c;
}

std::vector<NamedPlace> City::search(const std::string& text, const Pt* near, size_t limit) const {
    std::string needle = lower(text);
    struct Hit { double score; NamedPlace place; };
    std::vector<Hit> hits;
    auto consider = [&](const std::string& name, const std::string& kind, Pt pos) {
        int m = match(name, needle);
        if (m < 0) return;
        // One match grade outweighs 8 km, so "Clock Tower" beats a nearer "Old Clock Shop".
        double far = near ? std::min(20.0, haversine_m(*near, pos) / 1000) : 0;
        hits.push_back({m * 8.0 + far + static_cast<double>(name.size()) * 0.05, {name, kind, pos}});
    };
    for (auto& p : places_) consider(p.name, p.kind, p.pos);
    for (auto& r : graph.search_roads(text, 50)) consider(r.name, "road", r.pos);
    std::stable_sort(hits.begin(), hits.end(), [](const Hit& a, const Hit& b) { return a.score < b.score; });
    std::vector<NamedPlace> out;
    for (size_t i = 0; i < hits.size() && i < limit; i++) out.push_back(hits[i].place);
    return out;
}

std::string City::describe(Pt p) const {
    const NamedPlace *mark = nullptr, *area = nullptr;
    double md = 200, ad = 2500;
    for (auto& x : places_) {
        double d = haversine_m(p, x.pos);
        if (x.kind == "area") { if (d < ad) { ad = d; area = &x; } }
        else if (d < md) { md = d; mark = &x; }
    }
    std::string road = graph.nearest_road(p), out;
    auto part = [&](const std::string& s) {
        if (!s.empty() && lower(out).find(lower(s)) == std::string::npos) out += (out.empty() ? "" : ", ") + s;
    };
    if (mark) part("Near " + mark->name);
    part(road);
    if (area) part(area->name);
    return out;
}

void Cities::load(const std::string& dir) {
    std::error_code ec;
    for (auto& e : std::filesystem::directory_iterator(dir, ec)) {
        if (e.path().extension() != ".graph") continue;
        std::string err;
        auto c = City::load(dir, e.path().stem().string(), err);
        if (!c) throw std::runtime_error("Road data: " + err);
        all_.push_back(std::move(c));
    }
    if (all_.empty()) throw std::runtime_error("No road data in " + dir + ". Set DATA_DIR to the folder with the .graph files.");
}

const City* Cities::at(Pt p) const {
    for (auto& c : all_) if (c->graph.covers(p)) return c.get();
    return nullptr;
}

std::string encode_polyline(const std::vector<Pt>& pts) {
    std::string out;
    long long last[2] = {0, 0};
    auto put = [&](long long v) {
        unsigned long long u = v < 0 ? ~(static_cast<unsigned long long>(v) << 1) : static_cast<unsigned long long>(v) << 1;
        for (; u >= 0x20; u >>= 5) out += static_cast<char>((0x20 | (u & 0x1f)) + 63);
        out += static_cast<char>(u + 63);
    };
    for (auto& p : pts) {
        long long now[2] = {std::llround(p.lat * 1e5), std::llround(p.lng * 1e5)};
        for (int k = 0; k < 2; k++) { put(now[k] - last[k]); last[k] = now[k]; }
    }
    return out;
}

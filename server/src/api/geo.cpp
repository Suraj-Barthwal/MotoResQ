// Maps: search, naming a point, routes and nearby providers.
#include <cmath>

#include "api/search.hpp"

namespace api {
namespace {
// Query strings go through the same validation as JSON bodies.
Json::Value numbers_from_query(const CtxPtr& c, std::initializer_list<const char*> keys) {
    Json::Value v(Json::objectValue);
    for (auto k : keys) {
        std::string s = c->query(k);
        if (s.empty()) continue;
        char* end = nullptr;
        double d = std::strtod(s.c_str(), &end);
        v[k] = *end || !std::isfinite(d) ? Json::Value(s) : Json::Value(d);
    }
    return v;
}
Pt pair_from(const CtxPtr& c, const char* key) {
    std::string s = c->query(key);
    char *comma = nullptr, *end = nullptr;
    double a = std::strtod(s.c_str(), &comma);
    bool ok = s.size() <= 60 && comma != s.c_str() && *comma == ',';
    double b = ok ? std::strtod(comma + 1, &end) : 0;
    if (!ok || end == comma + 1 || *end || !(std::fabs(a) <= 90) || !(std::fabs(b) <= 180))
        throw ApiError(422, "invalid_fields", std::string("Give '") + key + "' as latitude,longitude.");
    return Pt(a, b);
}
}  // namespace

void add_geo_routes() {
    using namespace drogon;

    add({Get, "/v1/geocode", Access::Public, [](CtxPtr c) -> Task<Json::Value> {
        std::string q = trim(c->query("q"));
        if (!is_utf8(q) || q.size() < 2 || q.size() > 100) throw ApiError(422, "invalid_fields", "Type at least 2 letters to search.");
        auto n = numbers_from_query(c, {"lat", "lng"});
        Fields f(n);
        Pt at = f.has("lat") || f.has("lng") ? point(f, "lat", "lng") : Pt(30.3245, 78.0418);
        f.done();
        const City& city = city_at(at);
        Json::Value j;
        j["places"] = Json::arrayValue;
        for (auto& p : city.search(q, &at, 8)) {
            Json::Value x;
            x["name"] = p.name;
            x["kind"] = p.kind;
            x["detail"] = city.describe(p.pos);
            x["lat"] = p.pos.lat;
            x["lng"] = p.pos.lng;
            j["places"].append(x);
        }
        co_return j;
    }});

    add({Get, "/v1/reverse-geocode", Access::Public, [](CtxPtr c) -> Task<Json::Value> {
        auto n = numbers_from_query(c, {"lat", "lng"});
        Fields f(n);
        Pt at = point(f, "lat", "lng");
        f.done();
        Json::Value j;
        j["name"] = city_at(at).describe(at);
        j["lat"] = at.lat;
        j["lng"] = at.lng;
        co_return j;
    }});

    add({Get, "/v1/routes", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        Pt a = pair_from(c, "from"), b = pair_from(c, "to");
        const City& city = city_at(a);
        if (&city != &city_at(b)) throw ApiError(422, "outside_service_area", "Both points must be in the same city.");
        Drive r;
        co_await on_worker([&] { r = city.graph.route(a, b); });
        if (!r.ok) throw ApiError(422, "no_route", "There is no road route between those points.");
        Json::Value j;
        j["polyline"] = encode_polyline(r.pts);
        j["distance_m"] = whole(r.total_m());
        j["eta_seconds"] = whole(r.total_s());
        j["steps"] = Json::arrayValue;
        for (auto& s : r.steps) {
            Json::Value x;
            x["turn"] = s.turn;
            x["road"] = s.road;
            x["distance_m"] = whole(s.meters);
            j["steps"].append(x);
        }
        co_return j;
    }, true, true});

    add({Get, "/v1/providers/nearby", Access::Public, [](CtxPtr c) -> Task<Json::Value> {
        auto n = numbers_from_query(c, {"lat", "lng", "quantity", "dest_lat", "dest_lng"});
        n["service_id"] = c->query("service_id");
        if (auto i = c->query("item_id"); !i.empty()) n["item_id"] = i;
        Fields f(n);
        Search s = read_search(f);
        f.done();
        co_await check_search(s, f);
        auto found = co_await find_providers(s);

        Json::Value j;
        j["providers"] = Json::arrayValue;
        for (auto& x : found) {
            Json::Value p;
            for (auto k : {"id", "name", "kind", "is_demo", "lat", "lng", "rating_count"}) p[k] = x.row[k];
            int count = x.row["rating_count"].asInt();
            p["rating"] = count ? Json::Value(std::round(x.row["rating_sum"].asDouble() / count * 10) / 10) : Json::Value();
            p["distance_m"] = whole(x.drive.total_m());
            p["eta_seconds"] = whole(x.eta);
            p["route"] = encode_polyline(x.drive.pts);
            p["quote"] = quote_json(x.quote);
            p["recommended"] = j["providers"].empty();
            j["providers"].append(p);
        }
        co_return j;
    }, true, true});
}
}  // namespace api

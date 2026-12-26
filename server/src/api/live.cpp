#include "api/live.hpp"

#include <array>
#include <atomic>
#include <mutex>
#include <unordered_map>

#include "api/notify.hpp"
#include "api/search.hpp"
#include "domain/progress.hpp"

namespace api {
namespace {
using Clock = std::chrono::steady_clock;

// Kept only in memory: after a restart the next position rebuilds it from the database.
struct Live {
    std::mutex lock;
    std::string key;  // driver and leg this progress belongs to
    Progress p;
    Drive after;      // pickup to customer
    Clock::time_point seen;
    int near_looks = 0;
};
constexpr int kNearSeconds = 120;
std::mutex g_lock;
std::unordered_map<std::string, std::shared_ptr<Live>> g_live;

std::shared_ptr<Live> live_of(const std::string& trip) {
    std::lock_guard<std::mutex> hold(g_lock);
    auto& l = g_live[trip];
    if (!l) {
        l = std::make_shared<Live>();
        l->seen = Clock::now();
    }
    return l;
}
void forget(const std::string& trip) {
    std::lock_guard<std::mutex> hold(g_lock);
    g_live.erase(trip);
}

struct Where {
    State status;
    Flow flow;
    std::string driver;
    Pt at, pickup, customer, destination;
    Json::Value row;
};
// Null row: no such trip, or no driver, or the driver's position is not known.
Task<Where> where(std::string trip_id) {
    Where w;
    w.row = co_await json_row(db(), R"(
        select json_build_object('status', t.status, 'needs_pickup', s.needs_pickup, 'transports', s.transports_to is not null, 'driver', t.driver_id,
          'lat', extensions.st_y(l.location::extensions.geometry), 'lng', extensions.st_x(l.location::extensions.geometry), 'heading', l.heading,
          'age', extract(epoch from clock_timestamp() - l.received_at),
          'plat', extensions.st_y(p.location::extensions.geometry), 'plng', extensions.st_x(p.location::extensions.geometry),
          'clat', extensions.st_y(t.location::extensions.geometry), 'clng', extensions.st_x(t.location::extensions.geometry),
          'dlat', extensions.st_y(t.destination::extensions.geometry), 'dlng', extensions.st_x(t.destination::extensions.geometry))
        from public.trips t join public.services s on s.id = t.service_id join public.providers p on p.id = t.provider_id
        join public.driver_locations l on l.driver_id = t.driver_id where t.id = $1::uuid and private.trip_is_open(t.status))", trip_id);
    if (w.row.isNull()) co_return w;
    auto pt = [&](const char* a, const char* b) { return w.row[a].isNull() ? Pt() : Pt(w.row[a].asDouble(), w.row[b].asDouble()); };
    w.status = *state_from(w.row["status"].asString());
    w.flow = {w.row["needs_pickup"].asBool(), w.row["transports"].asBool()};
    w.driver = w.row["driver"].asString();
    w.at = pt("lat", "lng");
    w.pickup = pt("plat", "plng");
    w.customer = pt("clat", "clng");
    w.destination = pt("dlat", "dlng");
    co_return w;
}

Json::Value steps_json(const Drive& r) {
    Json::Value out(Json::arrayValue);
    double at = r.metres.size() > 1 ? r.metres[1] : 0;
    for (auto& s : r.steps) {
        Json::Value x;
        x["turn"] = s.turn;
        x["road"] = s.road;
        x["distance_m"] = whole(s.meters);
        x["at_m"] = whole(s.turn == std::string("arrive") ? r.total_m() : at);
        at += s.meters;
        out.append(x);
    }
    return out;
}
}  // namespace

void broadcast(const std::vector<std::string>& topics, const std::string& event, const Json::Value& payload) {
    static std::atomic<int64_t> quiet_until{0};
    if (topics.empty() || config().supabase_secret.empty()) return;
    Json::Value body;
    for (auto& t : topics) {
        Json::Value m;
        m["topic"] = t;
        m["event"] = event;
        m["payload"] = payload;
        m["private"] = true;
        body["messages"].append(m);
    }
    drogon::async_run([body]() -> Task<> {
        std::string error;
        try {
            auto res = co_await supabase_call(drogon::Post, "/realtime/v1/api/broadcast", body, 5.0);
            if (res->getStatusCode() >= 300) error = "status " + std::to_string(res->getStatusCode());
        } catch (const std::exception& e) {
            error = e.what();
        }
        if (error.empty()) co_return;
        int64_t now = Clock::now().time_since_epoch() / std::chrono::seconds(1);
        if (now < quiet_until.load()) co_return;  // one line per outage and half minute, not one per position
        quiet_until = now + 30;
        Json::Value f;
        f["error"] = error;
        log_event("error", "could not send live updates; clients will ask instead", f);
    });
}

Task<std::vector<std::string>> channels(std::string trip_id) {
    auto r = co_await db()->execSqlCoro(R"(
        select 'user:' || t.customer_id from public.trips t where t.id = $1::uuid
        union select 'provider:' || t.provider_id from public.trips t where t.id = $1::uuid and t.provider_id is not null
        union select 'user:' || d.user_id from public.trips t join public.drivers d on d.id = t.driver_id where t.id = $1::uuid and d.user_id is not null)", trip_id);
    std::vector<std::string> out;
    for (auto x : r) out.push_back(x[0].as<std::string>());
    co_return out;
}

Task<Json::Value> track(std::string trip_id, double accuracy_m, bool tell) {
    Where w = co_await where(trip_id);
    if (w.row.isNull()) {
        forget(trip_id);
        co_return Json::Value();
    }
    Json::Value out;
    out["trip_id"] = trip_id;
    for (auto k : {"lat", "lng", "heading"}) out[k] = w.row[k];
    out["seconds_ago"] = whole(w.row["age"].asDouble());
    std::string leg = leg_of(w.status, w.flow);
    if (!leg.empty()) {
        auto live = live_of(trip_id);
        std::string key = w.driver + leg;
        bool fits = false;
        {
            std::lock_guard<std::mutex> hold(live->lock);
            auto now = Clock::now();
            if (live->key == key && live->p.leg.ok) fits = live->p.follow(w.at, accuracy_m, std::chrono::duration<double>(now - live->seen).count());
            live->seen = now;
        }
        if (!fits) {
            const City& city = city_at(w.customer);
            Pt to = leg == "pickup" ? w.pickup : leg == "customer" ? w.customer : w.destination;
            Progress p;
            Drive after;
            co_await on_worker([&] {
                p.leg = city.graph.route(w.at, to);
                if (leg == "pickup") after = city.graph.route(w.pickup, w.customer);
            });
            if (p.leg.ok) {
                p.begin(w.at);
                if (after.ok) {
                    p.after_s = kCollectSeconds + after.total_s();
                    p.after_m = after.total_m();
                }
                std::lock_guard<std::mutex> hold(live->lock);
                live->key = key;
                live->p = std::move(p);
                live->after = std::move(after);
            }
        }
        std::string route, route_after;
        double left_s = 0, left_m = 0, after_s = 0, after_m = 0;
        {
            std::lock_guard<std::mutex> hold(live->lock);
            if (live->key == key) {
                route = encode_polyline(live->p.leg.pts);
                route_after = encode_polyline(live->after.pts);
                left_s = live->p.left_s();
                left_m = live->p.left_m();
                after_s = live->p.after_s;
                after_m = live->p.after_m;
            }
        }
        if (!route.empty()) {
            Json::Value v;
            v["driver"] = w.driver;
            out["leg"] = v["leg"] = leg;
            out["leg_seconds"] = v["leg_seconds"] = whole(left_s);
            out["leg_m"] = v["leg_m"] = whole(left_m);
            out["eta_seconds"] = v["eta_seconds"] = whole(left_s + after_s);
            out["distance_m"] = v["distance_m"] = whole(left_m + after_m);
            v["route"] = route;
            v["route_after"] = route_after;
            auto r = co_await db()->execSqlCoro(R"(
                insert into public.trip_live as l (trip_id, driver_id, leg, leg_seconds, leg_m, eta_seconds, distance_m, route, route_after)
                select $1::uuid, (v ->> 'driver')::uuid, v ->> 'leg', (v ->> 'leg_seconds')::int, (v ->> 'leg_m')::int, (v ->> 'eta_seconds')::int, (v ->> 'distance_m')::int,
                  v ->> 'route', v ->> 'route_after' from (select $2::jsonb as v) b
                on conflict (trip_id) do update set driver_id = excluded.driver_id, leg = excluded.leg, leg_seconds = excluded.leg_seconds, leg_m = excluded.leg_m,
                  eta_seconds = excluded.eta_seconds, distance_m = excluded.distance_m, route = excluded.route, route_after = excluded.route_after, updated_at = now(),
                  route_version = l.route_version + (l.route <> excluded.route or l.route_after <> excluded.route_after)::int
                returning route_version)", trip_id, to_line(v));
            out["route_version"] = r[0][0].as<int>();
        }
    }
    if (leg == "customer" && out.isMember("eta_seconds") && out["eta_seconds"].asInt64() <= kNearSeconds) {
        auto live = live_of(trip_id);
        bool first;
        {
            std::lock_guard<std::mutex> hold(live->lock);
            first = ++live->near_looks % 4 == 1;  // the database makes sure it is said once
        }
        if (first) co_await notify_near(trip_id);
    }
    if (tell) broadcast(co_await channels(trip_id), "position", out);
    co_return out;
}

Task<> announce(std::string trip_id) {
    co_await track(trip_id, 20, false);
    auto r = co_await db()->execSqlCoro("select status::text, version from public.trips where id = $1::uuid", trip_id);
    if (r.empty()) co_return;
    Json::Value j;
    j["trip_id"] = trip_id;
    j["status"] = r[0][0].as<std::string>();
    j["version"] = r[0][1].as<int>();
    auto to = co_await channels(trip_id);
    // Providers who are being asked, or whose offer just ended, are not on the trip but have a card on screen.
    auto asked = co_await db()->execSqlCoro("select distinct 'provider:' || provider_id from public.trip_offers where trip_id = $1::uuid "
                                            "and (status = 'pending' or responded_at > now() - interval '10 seconds')", trip_id);
    for (auto x : asked)
        if (auto t = x[0].as<std::string>(); std::find(to.begin(), to.end(), t) == to.end()) to.push_back(t);
    broadcast(to, "changed", j);
}

bool drive_on(const std::string& trip_id, double seconds, Pt& at, double& heading) {
    auto live = live_of(trip_id);
    std::lock_guard<std::mutex> hold(live->lock);
    if (live->key.empty() || live->p.left_s() < 0.5) return false;
    // Moved along the route itself: where a road doubles back, a position alone fits two places.
    live->p.at_s = std::min(live->p.leg.total_s(), live->p.at_s + seconds);
    at = live->p.leg.at(live->p.at_s, &heading);
    return true;
}

void add_live_routes() {
    using namespace drogon;
    // The way to go. The driver gets the current leg with its turns, everyone else the whole line to the customer.
    add({Get, "/v1/trips/{id}/route", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        auto role = co_await role_in(c->id, c->who);
        auto j = co_await track(c->id, 20, false);
        if (!j.isMember("leg")) throw ApiError(409, "no_route_yet", "The route appears once a driver is on the way.");
        auto live = live_of(c->id);
        std::lock_guard<std::mutex> hold(live->lock);
        j["polyline"] = encode_polyline(live->p.leg.pts);
        j["polyline_after"] = encode_polyline(live->after.pts);
        j["total_m"] = whole(live->p.leg.total_m());
        j["steps"] = role == "driver" ? steps_json(live->p.leg) : Json::Value(Json::arrayValue);
        co_return j;
    }, true, true});
}
}  // namespace api

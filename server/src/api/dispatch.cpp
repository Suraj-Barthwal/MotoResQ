// Matching: one offer at a time, with every deadline kept in Postgres so a restart loses nothing.
#include <algorithm>
#include <atomic>
#include <cmath>

#include "api/search.hpp"
#include "api/trips.hpp"

namespace api {
namespace {
enum class Offer { Made, Skipped, Over };  // Over: the trip is no longer searching

Task<Offer> make_offer(std::string trip_id, Found f, int radius) {
    Offer out = Offer::Over;
    co_await in_transaction([&, trip_id, radius](TxPtr tx) -> Task<Json::Value> {
        Trip t = co_await lock_trip(tx, trip_id);
        if (t.status != State::Searching) co_return Json::Value();
        out = Offer::Skipped;
        std::string provider = f.row["id"].asString();
        // Holding the provider row makes two trips take turns over its last free driver.
        auto p = co_await tx->execSqlCoro("select 1 from public.providers p where p.id = $1::uuid and p.status = 'approved' and p.online and private.open_now(p) for update", provider);
        if (p.empty()) co_return Json::Value();
        auto ok = co_await tx->execSqlCoro(R"(
            select private.spare_drivers($1::uuid, $2) > 0
              and not exists (select 1 from public.trip_offers where trip_id = $3::uuid and provider_id = $1::uuid)
              and ($4 = '' or exists (select 1 from public.provider_items where provider_id = $1::uuid and item_id = $4 and stock >= nullif($5, '')::numeric)))",
            provider, t.service, t.id, t.item, t.quantity);
        if (!ok[0][0].as<bool>()) co_return Json::Value();
        Quote q = capped(f.quote, t.total_paise);
        auto o = co_await tx->execSqlCoro(R"(
            insert into public.trip_offers (trip_id, provider_id, round, total_paise, payout_paise, quote, eta_seconds, distance_m, expires_at)
            select $1::uuid, p.id, 1 + (select count(*) from public.trip_offers where trip_id = $1::uuid), $3::bigint,
              $3::bigint - $3::bigint * coalesce(p.commission_bps, private.setting('commission_bps')::int) / 10000,
              $4::jsonb, $5::int, $6::int, clock_timestamp() + make_interval(secs => private.setting('offer_seconds')::int)
            from public.providers p where p.id = $2::uuid returning id::text)",
            t.id, provider, std::to_string(q.total_paise), to_line(quote_json(q)), std::to_string(std::llround(f.eta)), std::to_string(std::llround(f.drive.total_m())));
        co_await tx->execSqlCoro("update public.providers set offers_received = offers_received + 1 where id = $1::uuid", provider);
        co_await tx->execSqlCoro("update public.trips set search_radius_m = $2::int where id = $1::uuid", t.id, std::to_string(radius));
        Json::Value d;
        d["provider_id"] = provider;
        d["offer_id"] = o[0][0].as<std::string>();
        co_await move(tx, t, State::Offered, Actor::System, "", d);
        out = Offer::Made;
        co_return Json::Value();
    });
    co_return out;
}

Task<> expire_offer(std::string offer_id, std::string trip_id) {
    co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
        Trip t = co_await lock_trip(tx, trip_id);
        // Whoever got the lock first may already have answered it.
        auto r = co_await tx->execSqlCoro("update public.trip_offers set status = 'expired', responded_at = now() where id = $1::uuid and status = 'pending'", offer_id);
        if (r.affectedRows() && t.status == State::Offered) {
            Json::Value d;
            d["reason"] = "timeout";
            co_await move(tx, t, State::Searching, Actor::System, "", d);
        }
        co_return Json::Value();
    });
    co_await dispatch(trip_id);
}

Task<> accept_demo_offer(std::string offer_id) { co_await accept_offer(offer_id, "", ""); }

// One trip that keeps failing must not hold up the others.
Task<> guarded(Task<> work, std::string& error) {
    try { co_await std::move(work); }
    catch (const drogon::orm::DrogonDbException& e) { error = e.base().what(); }
    catch (const ApiError&) {}  // answered, cancelled or changed meanwhile
    catch (const std::exception& e) { error = e.what(); }
}

Task<> tick(std::string& error) {
    auto due = co_await db()->execSqlCoro("select id::text, trip_id::text from public.trip_offers where status = 'pending' and expires_at <= clock_timestamp() order by expires_at limit 50");
    for (auto r : due) co_await guarded(expire_offer(r[0].as<std::string>(), r[1].as<std::string>()), error);
    // Normally dispatched at once by whoever changed them; this picks up what a restart interrupted.
    auto waiting = co_await db()->execSqlCoro("select t.id::text from public.trips t where t.status = 'searching' and private.trip_ready(t) and t.updated_at < clock_timestamp() - interval '3 seconds' order by t.created_at limit 20");
    for (auto r : waiting) co_await guarded(dispatch(r[0].as<std::string>()), error);
    if (!config().demo_mode) co_return;
    auto demo = co_await db()->execSqlCoro("select o.id::text from public.trip_offers o join public.providers p on p.id = o.provider_id "
                                           "where o.status = 'pending' and p.is_demo and o.created_at < clock_timestamp() - interval '4 seconds' limit 20");
    for (auto r : demo) co_await guarded(accept_demo_offer(r[0].as<std::string>()), error);
}
}  // namespace

Task<> dispatch(std::string trip_id) {
    auto j = co_await json_row(db(), R"(
        select json_build_object('service_id', t.service_id, 'item_id', t.item_id, 'quantity', t.quantity, 'needs_pickup', s.needs_pickup, 'preferred', t.preferred_provider_id,
          'lat', extensions.st_y(t.location::extensions.geometry), 'lng', extensions.st_x(t.location::extensions.geometry),
          'dest_lat', extensions.st_y(t.destination::extensions.geometry), 'dest_lng', extensions.st_x(t.destination::extensions.geometry),
          'late', t.search_deadline <= clock_timestamp(), 'radius', t.search_radius_m, 'radii', private.setting('search_radii_m'))
        from public.trips t join public.services s on s.id = t.service_id where t.id = $1::uuid and t.status = 'searching' and private.trip_ready(t))", trip_id);
    if (j.isNull()) co_return;
    Search s;
    s.trip = trip_id;
    s.service = j["service_id"].asString();
    s.item = j["item_id"].asString();
    s.quantity = j["quantity"].asDouble();
    s.needs_pickup = j["needs_pickup"].asBool();
    s.preferred = j["preferred"].asString();
    s.at = Pt(j["lat"].asDouble(), j["lng"].asDouble());
    if ((s.has_dest = !j["dest_lat"].isNull())) s.dest = Pt(j["dest_lat"].asDouble(), j["dest_lng"].asDouble());

    if (!j["late"].asBool())
        for (auto& r : j["radii"]) {
            s.radius_m = r.asInt();
            if (s.radius_m < j["radius"].asInt()) continue;
            auto found = co_await find_providers(s);
            std::stable_partition(found.begin(), found.end(), [&](const Found& f) { return f.row["id"].asString() == s.preferred; });
            for (auto& f : found)
                if (co_await make_offer(trip_id, f, s.radius_m) != Offer::Skipped) co_return;
        }
    bool late = j["late"].asBool();
    co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
        Trip t = co_await lock_trip(tx, trip_id);
        if (t.status == State::Searching) {
            Json::Value d;
            d["reason"] = late ? "time_up" : "nobody_left";
            co_await move(tx, t, State::NoProviderFound, Actor::System, "", d);
        }
        co_return Json::Value();
    });
}

void start_timers() {
    static std::atomic<bool> running{false};
    static std::atomic<int> rest{0};  // seconds to back off after a failure, so an outage does not flood the log
    drogon::app().getLoop()->runEvery(1.0, [] {
        if (rest > 0) { rest--; return; }
        if (running.exchange(true)) return;
        drogon::async_run([]() -> Task<> {
            std::string error;
            co_await guarded(tick(error), error);
            if (!error.empty()) {
                Json::Value f;
                f["error"] = error;
                log_event("error", "matching timer failed, will retry", f);
                rest = 5;
            }
            running = false;
        });
    });
}
}  // namespace api

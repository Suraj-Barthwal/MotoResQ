// The driver's own actions: going online, reporting a position, and moving a job to its next stage.
#include <cmath>

#include "api/live.hpp"
#include "api/search.hpp"
#include "api/trips.hpp"

namespace api {
namespace {
constexpr int kPinTries = 5;

void need_driver(const Principal& p) {
    if (p.driver_id.empty()) throw ApiError(403, "forbidden", "This needs a driver account.");
}

Task<Json::Value> state(std::string driver) {
    co_return co_await json_row(db(), R"(
        select json_build_object('online', d.online, 'active_trip_id', (select t.id from public.trips t where t.driver_id = d.id and private.trip_is_open(t.status)))
        from public.drivers d where d.id = $1::uuid)", driver);
}
}  // namespace

void add_driver_routes() {
    using namespace drogon;

    add({Put, "/v1/driver/online", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        need_driver(c->who);
        Fields f(c->body);
        bool on = f.boolean("online");
        f.done();
        co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            co_await tx->execSqlCoro("select 1 from public.drivers where id = $1::uuid for update", c->who.driver_id);
            if (!on) {
                auto busy = co_await tx->execSqlCoro("select 1 from public.trips where driver_id = $1::uuid and private.trip_is_open(status)", c->who.driver_id);
                if (!busy.empty()) throw ApiError(409, "job_active", "Finish your job before you go offline.");
            }
            co_await tx->execSqlCoro("update public.drivers set online = $2::boolean where id = $1::uuid and active", c->who.driver_id, std::string(on ? "true" : "false"));
            co_return Json::Value();
        });
        co_return co_await state(c->who.driver_id);
    }});

    // Oldest first, so a queue built up without signal can be sent in one go. Only the newest is kept as "now".
    add({Post, "/v1/driver/locations", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        need_driver(c->who);
        const Json::Value& list = c->body["positions"];
        if (!list.isArray() || list.empty() || list.size() > 200) throw ApiError(422, "invalid_fields", "Send 1 to 200 positions.");
        Json::Value old(Json::arrayValue);
        for (Json::ArrayIndex i = 0; i + 1 < list.size(); i++) {  // the past only fills in the trip's trace, so a bad entry is skipped
            const auto& x = list[i];
            if (x.isObject() && x["lat"].isNumeric() && x["lng"].isNumeric() && std::fabs(x["lat"].asDouble()) <= 90 && std::fabs(x["lng"].asDouble()) <= 180 &&
                x["recorded_at"].isString() && is_time(x["recorded_at"].asString())) old.append(x);
        }
        const Json::Value& last = list[list.size() - 1];
        Fields f(last);
        Pt at = point(f, "lat", "lng");
        Json::Value v;
        v["lat"] = at.lat;
        v["lng"] = at.lng;
        v["recorded_at"] = f.text("recorded_at", 20, 35);
        if (!is_time(v["recorded_at"].asString())) f.fail("recorded_at", "is not a valid time");
        if (f.has("heading")) v["heading"] = std::fmod(f.number("heading", 0, 360), 360.0);
        if (f.has("speed_mps")) v["speed_mps"] = f.number("speed_mps", 0, 100);
        if (f.has("accuracy_m")) v["accuracy_m"] = f.number("accuracy_m", 0, 100000);
        f.done();
        city_at(at);
        old.append(v);
        // Phones' clocks drift, so times from the future are pulled back. Late arrivals never replace a newer fix.
        // A jump faster than 60 m/s is a bad reading; it is believed only once enough time has passed to drive there.
        // A reading vaguer than 500 m, usual on a computer without GPS, says the driver is there but not where: the last good place stays.
        auto r = co_await db()->execSqlCoro(R"(
            insert into public.driver_locations as l (driver_id, location, heading, speed_mps, accuracy_m, recorded_at)
            select d.id, extensions.st_point((v ->> 'lng')::float8, (v ->> 'lat')::float8, 4326)::extensions.geography, (v ->> 'heading')::real, (v ->> 'speed_mps')::real,
              (v ->> 'accuracy_m')::real, least((v ->> 'recorded_at')::timestamptz, now())
            from public.drivers d, (select $2::jsonb as v) b where d.id = $1::uuid and d.online
            on conflict (driver_id) do update set location = case when excluded.accuracy_m > 500 and coalesce(l.accuracy_m, 0) <= 500 then l.location else excluded.location end,
              heading = excluded.heading, speed_mps = excluded.speed_mps, accuracy_m = case when excluded.accuracy_m > 500 and coalesce(l.accuracy_m, 0) <= 500 then l.accuracy_m else excluded.accuracy_m end,
              recorded_at = excluded.recorded_at, received_at = now() where excluded.recorded_at >= l.recorded_at
              and (excluded.accuracy_m > 500 or extensions.st_distance(l.location, excluded.location) < 500 + 60 * extract(epoch from now() - l.received_at)) returning 1)", c->who.driver_id, to_line(v));
        auto j = co_await state(c->who.driver_id);
        std::string trip = j["active_trip_id"].asString();
        j["live"] = Json::Value();
        if (trip.empty() || r.empty()) co_return j;
        // At most one point in 15 seconds is kept, however often they arrive or are sent again.
        co_await db()->execSqlCoro(R"(
            insert into public.trip_locations (trip_id, driver_id, location, recorded_at)
            select $1::uuid, $2::uuid, extensions.st_point((x.v ->> 'lng')::float8, (x.v ->> 'lat')::float8, 4326)::extensions.geography, x.at
            from (select distinct on (floor(extract(epoch from (v ->> 'recorded_at')::timestamptz) / 15)) v, (v ->> 'recorded_at')::timestamptz as at
              from jsonb_array_elements($3::jsonb) v order by floor(extract(epoch from (v ->> 'recorded_at')::timestamptz) / 15), (v ->> 'recorded_at')::timestamptz) x
            join public.trips t on t.id = $1::uuid
            where x.at between t.accepted_at and now() + interval '5 seconds' and not exists (select 1 from public.trip_locations p where p.trip_id = $1::uuid
              and floor(extract(epoch from p.recorded_at) / 15) = floor(extract(epoch from x.at) / 15)))", trip, c->who.driver_id, to_line(old));
        double accuracy = v.isMember("accuracy_m") ? v["accuracy_m"].asDouble() : 20;
        if (accuracy <= 500) j["live"] = co_await track(trip, accuracy);  // a rougher fix proves presence, not progress
        co_return j;
    }});

    // Today, in India: jobs finished, their value, and the cash the driver is carrying.
    add({Get, "/v1/driver/today", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        need_driver(c->who);
        co_return co_await json_row(db(), R"(
            select json_build_object('jobs', count(*), 'total_paise', coalesce(sum(total_paise), 0), 'cash_paise', coalesce(sum(total_paise) filter (where payment_method = 'cash'), 0),
              'rating', (select case when d.rating_count > 0 then round(d.rating_sum::numeric / d.rating_count, 1) end from public.drivers d where d.id = $1::uuid),
              'has_photo', (select d.photo_path is not null from public.drivers d where d.id = $1::uuid))
            from public.trips where driver_id = $1::uuid and status = 'completed'
              and ended_at >= date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')", c->who.driver_id);
    }});

    add({Post, "/v1/trips/{id}/advance", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        need_driver(c->who);
        Fields f(c->body);
        auto to = state_from(f.text("to", 1, 40));
        if (!to) f.fail("to", "is not a stage");
        std::string pin = f.opt_text("pin", 0, 8).value_or("");
        bool placed = f.has("lat") && f.has("lng");
        Pt at = placed ? point(f, "lat", "lng") : Pt();
        f.done();
        auto out = co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            Json::Value j;
            Trip t = co_await lock_trip(tx, c->id);
            if (t.driver != c->who.driver_id) not_found();
            if (t.status == *to) co_return j;  // a retry after a lost reply
            if (*to == State::InService && can_move(t.status, *to, Actor::Driver, t.flow)) {
                if (t.pin_attempts >= kPinTries) throw ApiError(409, "pin_locked", "Too many wrong tries. Ask the customer to get a new PIN in their app.");
                if (pin != t.pin) {
                    // Counted, so this has to be committed before the error is reported.
                    co_await tx->execSqlCoro("update public.trips set pin_attempts = pin_attempts + 1 where id = $1::uuid", t.id);
                    j["tries_left"] = kPinTries - t.pin_attempts - 1;
                    co_return j;
                }
            }
            co_await move(tx, t, *to, Actor::Driver, c->who.id, Json::objectValue, placed ? &at : nullptr);
            co_return j;
        });
        if (!out.isNull()) {
            Json::Value e;
            e["pin"] = "does not match";
            throw ApiError(422, "wrong_pin", "That PIN does not match. Tries left: " + std::to_string(out["tries_left"].asInt()) + ".", e);
        }
        co_return co_await trip_view(c->id, "driver");
    }});
}
}  // namespace api

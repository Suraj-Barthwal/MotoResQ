// Drives demo drivers along their real routes so that one person can try the whole journey.
// Only demo rows are touched, and the server refuses to start with demo mode on in production.
#include <atomic>

#include "api/live.hpp"
#include "domain/progress.hpp"

namespace api {
namespace {
Task<> step(Json::Value t) {
    std::string id = t["id"].asString(), driver = t["driver"].asString();
    State s = *state_from(t["status"].asString());
    Flow flow{t["needs_pickup"].asBool(), t["transports"].asBool()};
    double waited = t["waited"].asDouble() * config().demo_speed / 4;  // a faster demo also waits less
    bool moving = s == State::EnRouteToPickup || s == State::EnRouteToCustomer || s == State::Transporting;
    if (moving) {
        Pt at;
        double heading = 0;
        if (!drive_on(id, config().demo_speed, at, heading)) {
            auto now = co_await track(id);  // no route in memory after a restart, or already there
            moving = now["leg_seconds"].asInt() > 1;  // the last half second rounds up to 1
        } else {
            co_await db()->execSqlCoro("update public.driver_locations set location = extensions.st_point($3::float8, $2::float8, 4326)::extensions.geography, heading = $4::real, "
                                       "recorded_at = now(), received_at = now() where driver_id = $1::uuid", driver, std::to_string(at.lat), std::to_string(at.lng), std::to_string(heading));
            co_await track(id);
        }
        if (moving) co_return;
    } else if (waited < (s == State::Arrived || s == State::InService ? 8 : 3)) {
        co_return;
    }
    auto next = next_stage(s, flow);
    if (!next) co_return;
    co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
        Trip x = co_await lock_trip(tx, id);
        if (x.status != s || x.driver != driver) co_return Json::Value();  // cancelled meanwhile
        Json::Value d;
        d["demo"] = true;  // a demo driver cannot ask for the PIN
        co_await move(tx, x, *next, Actor::Driver, "", d);
        // Back to where the next request expects them.
        if (*next == State::Completed)
            co_await tx->execSqlCoro("update public.driver_locations l set location = p.location, received_at = now() from public.drivers d join public.providers p on p.id = d.provider_id "
                                     "where d.id = $1::uuid and l.driver_id = d.id", driver);
        co_return Json::Value();
    });
}

Task<> tick(std::string& error) {
    auto jobs = co_await json_row(db(), R"(
        select coalesce(json_agg(json_build_object('id', t.id, 'driver', t.driver_id, 'status', t.status, 'needs_pickup', s.needs_pickup, 'transports', s.transports_to is not null,
          'waited', extract(epoch from now() - (select max(e.created_at) from public.trip_events e where e.trip_id = t.id)))), '[]')
        from public.trips t join public.services s on s.id = t.service_id join public.drivers d on d.id = t.driver_id
        where d.is_demo and private.trip_is_open(t.status))");
    for (auto& t : jobs) {
        try { co_await step(t); }
        catch (const ApiError&) {}
        catch (const drogon::orm::DrogonDbException& e) { error = e.base().what(); }
        catch (const std::exception& e) { error = e.what(); }
    }
}
}  // namespace

void start_simulator() {
    if (!config().demo_mode || config().production()) return;
    static std::atomic<bool> running{false};
    drogon::app().getLoop()->runEvery(1.0, [] {
        if (running.exchange(true)) return;
        drogon::async_run([]() -> Task<> {
            std::string error;
            try { co_await tick(error); }
            catch (const drogon::orm::DrogonDbException& e) { error = e.base().what(); }
            catch (const std::exception& e) { error = e.what(); }
            if (!error.empty()) {
                Json::Value f;
                f["error"] = error;
                log_event("error", "simulator step failed, will retry", f);
            }
            running = false;
        });
    });
}
}  // namespace api

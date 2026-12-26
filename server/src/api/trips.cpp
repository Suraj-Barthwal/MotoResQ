// Requests and trips, for the customer and the provider. Stage changes by the driver are in driver.cpp.
#include "api/notify.hpp"
#include "api/trips.hpp"

#include <cmath>

#include "api/payments.hpp"
#include "api/search.hpp"
#include "crypto.hpp"

namespace api {
namespace {
std::string str(const drogon::orm::Field& f) { return f.isNull() ? "" : f.as<std::string>(); }

// Everything any participant may see. trim_for() then removes what this one may not.
const char* kTripJson = R"(json_build_object(
  'id', t.id, 'code', t.code, 'status', t.status, 'version', t.version, 'service_id', t.service_id, 'need', s.need, 'service_name', s.name,
  'needs_pickup', s.needs_pickup, 'transports', s.transports_to is not null,
  'item', i.name, 'item_id', t.item_id, 'unit', i.unit, 'quantity', t.quantity,
  'lat', extensions.st_y(t.location::extensions.geometry), 'lng', extensions.st_x(t.location::extensions.geometry), 'address', t.address,
  'dest_lat', extensions.st_y(t.destination::extensions.geometry), 'dest_lng', extensions.st_x(t.destination::extensions.geometry), 'destination_name', t.destination_name,
  'note', t.note, 'payment_method', t.payment_method, 'price', t.price, 'total_paise', t.total_paise, 'quoted_paise', (t.quote ->> 'total_paise')::bigint,
  'cancel_fee_paise', t.cancel_fee_paise, 'cancel_reason', t.cancel_reason, 'pin', t.pin, 'pin_locked', t.pin_attempts >= 5,
  'payment', private.payment_view(t), 'payout_paise', t.total_paise - t.total_paise * t.commission_bps / 10000,
  'created_at', t.created_at, 'accepted_at', t.accepted_at, 'arrived_at', t.arrived_at, 'ended_at', t.ended_at,
  -- Between two positions the time runs on for a while. Without signal it stops, rather than promise an arrival nobody can see.
  'eta_seconds', case when t.status in ('driver_assigned', 'en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'transporting') and l.trip_id is not null
      then greatest(0, l.eta_seconds - least(30, extract(epoch from now() - l.updated_at)))::int
    when t.status in ('accepted', 'driver_assigned', 'en_route_to_pickup', 'picked_up', 'en_route_to_customer')
      then greatest(0, t.eta_seconds - extract(epoch from now() - t.accepted_at))::int end,
  'live', case when dl.driver_id is not null and private.trip_is_open(t.status) then json_build_object('trip_id', t.id,
    'lat', extensions.st_y(dl.location::extensions.geometry), 'lng', extensions.st_x(dl.location::extensions.geometry), 'heading', dl.heading,
    'seconds_ago', greatest(0, extract(epoch from now() - dl.received_at))::int, 'leg', l.leg, 'leg_seconds', l.leg_seconds, 'leg_m', l.leg_m,
    'eta_seconds', l.eta_seconds, 'distance_m', l.distance_m, 'route_version', l.route_version) end,
  'photos', json_build_object('problem', t.photo_path is not null, 'proof', t.proof_photo_path is not null, 'driver', d.photo_path is not null),
  'stars', json_build_object('customer', (select max(r.stars) from public.ratings r where r.trip_id = t.id and r.rater_id = t.customer_id),
    'provider', (select r.stars from public.ratings r where r.trip_id = t.id and r.rater_id = p.owner_id and r.subject = 'customer'),
    'driver', (select r.stars from public.ratings r where r.trip_id = t.id and r.rater_id = d.user_id and r.subject = 'customer')),
  'reports', (select coalesce(json_object_agg(x.role, json_build_object('status', x.status, 'answer', x.answer)), '{}')
    from (select distinct on (r.role) r.role, r.status, r.answer from public.trip_reports r where r.trip_id = t.id order by r.role, r.created_at desc) x),
  'vehicle', (select json_build_object('label', v.label, 'plate', v.plate, 'kind', v.kind) from public.vehicles v where v.id = t.vehicle_id),
  'offer', (select json_build_object('provider_name', op.name, 'seconds_left', greatest(0, extract(epoch from o.expires_at - clock_timestamp()))::int)
    from public.trip_offers o join public.providers op on op.id = o.provider_id where o.trip_id = t.id and o.status = 'pending'),
  'asked', (select count(*) from public.trip_offers o where o.trip_id = t.id),
  'provider', case when p.id is not null then json_build_object('id', p.id, 'name', p.name, 'kind', p.kind, 'is_demo', p.is_demo, 'phone', p.phone,
    'lat', extensions.st_y(p.location::extensions.geometry), 'lng', extensions.st_x(p.location::extensions.geometry),
    'rating', case when p.rating_count > 0 then round(p.rating_sum::numeric / p.rating_count, 1) end, 'rating_count', p.rating_count) end,
  'driver', case when d.id is not null then json_build_object('id', d.id, 'name', d.display_name, 'phone', d.phone, 'vehicle_kind', d.vehicle_kind,
    'vehicle_label', d.vehicle_label, 'plate', d.plate, 'is_demo', d.is_demo,
    'rating', case when d.rating_count > 0 then round(d.rating_sum::numeric / d.rating_count, 1) end, 'rating_count', d.rating_count) end,
  'customer', json_build_object('name', split_part(c.full_name, ' ', 1), 'phone', c.phone,
    'rating', case when c.rating_count > 0 then round(c.rating_sum::numeric / c.rating_count, 1) end, 'rating_count', c.rating_count),
  'events', (select coalesce(json_agg(json_build_object('status', e.to_status, 'at', e.created_at, 'by', e.actor_role) order by e.id), '[]')
    from public.trip_events e where e.trip_id = t.id)))";
const char* kTripFrom = R"( from public.trips t join public.services s on s.id = t.service_id join public.profiles c on c.id = t.customer_id
  left join public.service_items i on i.id = t.item_id left join public.providers p on p.id = t.provider_id left join public.drivers d on d.id = t.driver_id
  left join public.driver_locations dl on dl.driver_id = t.driver_id left join public.trip_live l on l.trip_id = t.id and l.driver_id = t.driver_id )";

void trim_for(Json::Value& t, const std::string& role) {
    State s = *state_from(t["status"].asString());
    t["my_stars"] = t["stars"][role];
    t.removeMember("stars");
    t["report"] = t["reports"][role];
    t.removeMember("reports");
    if (role == "customer") {
        t.removeMember("payout_paise");
        t.removeMember("customer");
        // The PIN means "my driver is really here", so it exists only while there is a driver.
        if (t["driver"].isNull() || !is_open(s) || s > State::Arrived) t.removeMember("pin");
    } else {
        for (auto k : {"pin", "offer", "asked", "quoted_paise", "payment"}) t.removeMember(k);
        if (role == "driver") {
            for (auto k : {"payout_paise", "cancel_fee_paise"}) t.removeMember(k);
            auto next = next_stage(s, {t["needs_pickup"].asBool(), t["transports"].asBool()});
            t["next"] = next ? Json::Value(name(*next)) : Json::Value();
        }
        if (!is_open(s)) for (auto k : {"lat", "lng", "dest_lat", "dest_lng", "address", "destination_name", "note", "vehicle"}) t[k] = Json::Value();
    }
    if (!is_open(s))
        for (auto who : {"customer", "driver", "provider"})
            if (t.isMember(who) && t[who].isObject()) t[who]["phone"] = Json::Value();
}

// What the customer would pay to cancel now. Nothing before a driver sets off, nor shortly after.
Task<Json::Value> cancel_quote(DbPtr c, Trip t) {
    Json::Value j;
    j["fee_paise"] = 0;
    if (t.payment_method == "cash" || !has_set_off(t.status)) co_return j;
    auto r = co_await c->execSqlCoro(R"(
        select least($2::bigint, private.setting('cancel_fee_paise')::bigint),
          coalesce(max(created_at) + make_interval(secs => private.setting('cancel_grace_seconds')::int) > clock_timestamp(), false)
        from public.trip_events where id = (select min(e.id) from public.trip_events e where e.trip_id = $1::uuid and e.to_status in ('en_route_to_pickup', 'en_route_to_customer')
          and e.id > coalesce((select max(a.id) from public.trip_events a where a.trip_id = $1::uuid and a.to_status = 'accepted'), 0)))",
        t.id, std::to_string(t.total_paise));
    if (!r[0][1].as<bool>()) j["fee_paise"] = Json::Int64(r[0][0].as<int64_t>());
    co_return j;
}

Task<> withdraw_offer(TxPtr tx, const Trip& t) {
    // An offer the provider never got to answer does not count against them.
    co_await tx->execSqlCoro(R"(
        with o as (update public.trip_offers set status = 'withdrawn', responded_at = now() where trip_id = $1::uuid and status = 'pending' returning provider_id)
        update public.providers p set offers_received = greatest(0, p.offers_received - 1) from o where p.id = o.provider_id)", t.id);
}

std::string idempotency_key(CtxPtr c) {
    std::string k = c->req->getHeader("idempotency-key");
    if (k.size() < 8 || k.size() > 80 || !is_utf8(k)) throw ApiError(422, "idempotency_key_needed", "Send an Idempotency-Key of 8 to 80 characters.");
    return k;
}

Task<std::string> trip_for_key(std::string customer, std::string key) {
    auto r = co_await db()->execSqlCoro("select id::text from public.trips where customer_id = $1::uuid and idempotency_key = $2", customer, key);
    co_return r.empty() ? "" : r[0][0].as<std::string>();
}

void need_customer(const Principal& p) {
    if (p.role != "customer") throw ApiError(403, "customers_only", "Use a customer account to ask for help.");
    if (!p.email_verified) throw ApiError(403, "email_not_verified", "Confirm your email address first.");
}

// Stores a new trip and starts its search. Returns the existing one when the same request arrives twice.
Task<std::string> create_trip(CtxPtr c, std::string key, Json::Value v) {
    v["customer_id"] = c->who.id;
    v["key"] = key;
    std::string id;
    for (int attempt = 0; attempt < 3 && id.empty(); attempt++) {
        v["code"] = random_pick("ABCDEFGHJKMNPQRSTUVWXYZ23456789", 6);  // no letters that sound or look alike
        v["pin"] = random_pick("0123456789", 4);
        auto out = co_await in_transaction([v](TxPtr tx) -> Task<Json::Value> {
            auto r = co_await tx->execSqlCoro(R"(
                insert into public.trips (code, customer_id, city_id, service_id, preferred_provider_id, vehicle_id, item_id, quantity, location, address,
                  destination, destination_name, note, photo_path, quote, price, total_paise, commission_bps, payment_method, pin, search_radius_m, search_deadline, idempotency_key)
                select v ->> 'code', (v ->> 'customer_id')::uuid, v ->> 'city_id', v ->> 'service_id', (v ->> 'provider_id')::uuid, (v ->> 'vehicle_id')::uuid,
                  v ->> 'item_id', (v ->> 'quantity')::numeric,
                  extensions.st_point((v ->> 'lng')::float8, (v ->> 'lat')::float8, 4326)::extensions.geography, v ->> 'address',
                  case when v ? 'dest_lat' then extensions.st_point((v ->> 'dest_lng')::float8, (v ->> 'dest_lat')::float8, 4326)::extensions.geography end,
                  v ->> 'destination_name', v ->> 'note', v ->> 'photo_path', v -> 'quote', v -> 'quote', (v -> 'quote' ->> 'total_paise')::bigint,
                  private.setting('commission_bps')::int, v ->> 'payment_method', v ->> 'pin', (private.setting('search_radii_m') ->> 0)::int,
                  now() + make_interval(secs => private.setting('search_seconds')::int), v ->> 'key'
                from (select $1::jsonb as v) b on conflict do nothing returning id::text)", to_line(v));
            Json::Value o;
            if (r.empty()) co_return o;
            o["id"] = r[0][0].as<std::string>();
            co_await tx->execSqlCoro("insert into public.trip_events (trip_id, to_status, actor_id, actor_role) values ($1::uuid, 'searching', $2::uuid, 'customer')",
                                     o["id"].asString(), v["customer_id"].asString());
            co_return o;
        });
        if (!out.isNull()) {
            id = out["id"].asString();
            break;
        }
        if (id = co_await trip_for_key(c->who.id, key); !id.empty()) co_return id;
        auto open = co_await db()->execSqlCoro("select 1 from public.trips where customer_id = $1::uuid and private.trip_is_open(status)", c->who.id);
        if (!open.empty()) throw ApiError(409, "trip_active", "You already have a request in progress. Finish or cancel it first.");
    }
    if (id.empty()) throw std::runtime_error("could not create a trip");
    c->status = 201;
    try {
        co_await dispatch(id);
    } catch (const std::exception& e) {  // the trip is saved, and the timer tries again within seconds
        Json::Value f;
        f["request_id"] = c->request_id;
        f["error"] = e.what();
        log_event("error", "first offer failed, will retry", f);
    }
    co_return id;
}

Json::Value ok() {
    Json::Value j;
    j["ok"] = true;
    return j;
}
}  // namespace

Task<Trip> lock_trip(TxPtr tx, std::string id) {
    auto r = co_await tx->execSqlCoro(R"(
        select t.status::text, t.service_id, t.item_id, t.customer_id::text, t.provider_id::text, t.driver_id::text, t.payment_method, t.pin,
          coalesce(t.quantity, 0)::text, t.total_paise, t.pin_attempts, s.needs_pickup, s.transports_to is not null
        from public.trips t join public.services s on s.id = t.service_id where t.id = $1::uuid for update of t)", id);
    if (r.empty()) not_found();
    auto x = r[0];
    Trip t;
    t.id = id;
    t.status = *state_from(x[0].as<std::string>());
    t.service = str(x[1]);
    t.item = str(x[2]);
    t.customer = str(x[3]);
    t.provider = str(x[4]);
    t.driver = str(x[5]);
    t.payment_method = str(x[6]);
    t.pin = str(x[7]);
    t.quantity = str(x[8]);
    t.total_paise = x[9].as<int64_t>();
    t.pin_attempts = x[10].as<int>();
    t.flow = {x[11].as<bool>(), x[12].as<bool>()};
    co_return t;
}

Task<> move(TxPtr tx, Trip& t, State to, Actor who, std::string actor_id, Json::Value detail, const Pt* at) {
    if (!can_move(t.status, to, who, t.flow)) throw ApiError(409, "wrong_state", "This request has already moved on. The screen will update.");
    std::string point = at ? "POINT(" + std::to_string(at->lng) + " " + std::to_string(at->lat) + ")" : "";
    co_await tx->execSqlCoro(R"(
        with moved as (
          update public.trips set status = $2::public.trip_status, version = version + 1,
            accepted_at = case $2 when 'accepted' then clock_timestamp() when 'searching' then null else accepted_at end,
            arrived_at = case $2 when 'arrived' then clock_timestamp() when 'searching' then null else arrived_at end,
            ended_at = case when private.trip_is_open($2::public.trip_status) then null else clock_timestamp() end
          where id = $1::uuid returning id)
        insert into public.trip_events (trip_id, from_status, to_status, actor_id, actor_role, detail, location, created_at)
        select id, $3::public.trip_status, $2::public.trip_status, nullif($4, '')::uuid, $5, $6::jsonb, extensions.st_geogfromtext(nullif($7, '')), clock_timestamp() from moved)",
        t.id, std::string(name(to)), std::string(name(t.status)), actor_id, std::string(name(who)), to_line(detail), point);
    const State from = t.status;
    t.status = to;
    co_await notify_move(tx, t, from, who, actor_id, detail);
    if (to == State::Accepted || !is_open(to)) co_await settle_payments(tx, t);
    touch(tx, t.id);
}

Task<> give_back_stock(TxPtr tx, const Trip& t) {
    if (t.item.empty() || t.provider.empty() || !stock_is_reserved(t.status)) co_return;
    co_await tx->execSqlCoro("update public.provider_items set stock = stock + $3::numeric where provider_id = $1::uuid and item_id = $2", t.provider, t.item, t.quantity);
}

Task<bool> assign_driver(TxPtr tx, Trip& t, std::string driver_id, Actor who, std::string actor_id) {
    bool automatic = driver_id.empty();
    if (automatic) {
        auto r = co_await tx->execSqlCoro(R"(
            select d.id::text from public.drivers d join public.driver_locations l on l.driver_id = d.id join public.providers p on p.id = d.provider_id
            join public.trips t on t.id = $1::uuid
            where d.id in (select id from private.free_drivers($2::uuid, $3))
            order by extensions.st_distance(l.location, case when $4::boolean then p.location else t.location end) limit 1 for update of d skip locked)",
            t.id, t.provider, t.service, std::string(t.flow.needs_pickup ? "true" : "false"));
        if (r.empty()) co_return false;
        driver_id = r[0][0].as<std::string>();
    } else {
        auto r = co_await tx->execSqlCoro("select online, vehicle_kind from public.drivers where id = $1::uuid and provider_id = $2::uuid and active for update", driver_id, t.provider);
        if (r.empty()) not_found();
        if (!r[0][0].as<bool>()) throw ApiError(409, "driver_offline", "This driver is offline. Ask them to go online first.");
        if (t.service == "tow" && r[0][1].as<std::string>() != "tow_truck") throw ApiError(409, "wrong_vehicle", "This job needs a tow truck.");
    }
    // Looked up after taking the lock, so a job given a moment ago by someone else is seen.
    auto busy = co_await tx->execSqlCoro("select 1 from public.trips where driver_id = $1::uuid and id <> $2::uuid and private.trip_is_open(status)", driver_id, t.id);
    if (!busy.empty()) {
        if (automatic) co_return false;
        throw ApiError(409, "driver_busy", "This driver already has a job.");
    }
    if (!t.driver.empty() && t.driver != driver_id) {
        auto old = co_await tx->execSqlCoro("select 'user:' || user_id from public.drivers where id = $1::uuid and user_id is not null", t.driver);
        if (!old.empty()) touch_channel(tx, old[0][0].as<std::string>(), t.id);
    }
    co_await tx->execSqlCoro("update public.trips set driver_id = $2::uuid, pin_attempts = 0 where id = $1::uuid", t.id, driver_id);
    Json::Value d;
    d["driver_id"] = driver_id;
    co_await move(tx, t, State::DriverAssigned, who, actor_id, d);
    t.driver = driver_id;
    co_return true;
}

Task<std::string> accept_offer(std::string offer_id, std::string provider_id, std::string actor_id) {
    auto out = co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
        Json::Value j;
        auto o = co_await tx->execSqlCoro("select o.trip_id::text, o.provider_id::text from public.trip_offers o join public.providers p on p.id = o.provider_id "
                                          "where o.id = $1::uuid and (o.provider_id = nullif($2, '')::uuid or ($2 = '' and p.is_demo))", offer_id, provider_id);
        if (o.empty()) not_found();
        std::string provider = o[0][1].as<std::string>();
        Trip t = co_await lock_trip(tx, o[0][0].as<std::string>());
        j["id"] = t.id;
        auto now = co_await tx->execSqlCoro("select status::text, expires_at > clock_timestamp() from public.trip_offers where id = $1::uuid", offer_id);
        std::string status = now[0][0].as<std::string>();
        if (status == "accepted" && t.provider == provider) co_return j;  // a repeated tap or retry
        if (status == "expired" || (status == "pending" && !now[0][1].as<bool>())) throw ApiError(409, "offer_expired", "Time ran out, so this request went to someone else.");
        if (status != "pending" || t.status != State::Offered) throw ApiError(409, "offer_gone", "This request is no longer available.");
        if (!t.item.empty()) {
            auto s = co_await tx->execSqlCoro("update public.provider_items set stock = stock - $3::numeric where provider_id = $1::uuid and item_id = $2 and stock >= $3::numeric", provider, t.item, t.quantity);
            if (!s.affectedRows()) throw ApiError(409, "out_of_stock", "You no longer have enough stock for this. Update your stock or decline.");
        }
        co_await tx->execSqlCoro("update public.trip_offers set status = 'accepted', responded_at = now() where id = $1::uuid", offer_id);
        co_await tx->execSqlCoro(R"(
            update public.trips t set provider_id = o.provider_id, price = o.quote, total_paise = o.total_paise, eta_seconds = o.eta_seconds, eta_distance_m = o.distance_m,
              commission_bps = coalesce(p.commission_bps, private.setting('commission_bps')::int)
            from public.trip_offers o join public.providers p on p.id = o.provider_id where o.id = $1::uuid and t.id = o.trip_id)", offer_id);
        t.provider = provider;
        co_await move(tx, t, State::Accepted, Actor::Provider, actor_id);
        auto p = co_await tx->execSqlCoro("update public.providers set offers_accepted = offers_accepted + 1 where id = $1::uuid returning auto_assign", provider);
        if (p[0][0].as<bool>()) co_await assign_driver(tx, t, "", Actor::System, "");
        co_return j;
    });
    co_return out["id"].asString();
}

Task<> decline_offer(std::string offer_id, std::string provider_id, std::string actor_id) {
    auto out = co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
        Json::Value j;
        auto o = co_await tx->execSqlCoro("select trip_id::text from public.trip_offers where id = $1::uuid and provider_id = $2::uuid", offer_id, provider_id);
        if (o.empty()) not_found();
        Trip t = co_await lock_trip(tx, o[0][0].as<std::string>());
        auto r = co_await tx->execSqlCoro("update public.trip_offers set status = 'declined', responded_at = now() where id = $1::uuid and status = 'pending'", offer_id);
        if (!r.affectedRows()) co_return j;  // already answered or timed out: nothing left to decline
        co_await move(tx, t, State::Searching, Actor::Provider, actor_id);
        j["id"] = t.id;
        co_return j;
    });
    if (!out.isNull()) co_await dispatch(out["id"].asString());
}

Task<Json::Value> trip_view(std::string id, std::string role) {
    auto t = co_await json_row(db(), std::string("select ") + kTripJson + kTripFrom + "where t.id = $1::uuid", id);
    if (t.isNull()) not_found();
    trim_for(t, role);
    co_return t;
}

Task<std::string> role_in(std::string trip_id, Principal who) {
    auto r = co_await db()->execSqlCoro(R"(
        select case when customer_id = $2::uuid then 'customer' when provider_id = nullif($3, '')::uuid then 'provider' when driver_id = nullif($4, '')::uuid then 'driver' end
        from public.trips where id = $1::uuid)", trip_id, who.id, who.provider_id, who.driver_id);
    if (r.empty() || r[0][0].isNull()) not_found();  // the same answer whether or not the trip exists
    co_return r[0][0].as<std::string>();
}

void add_trip_routes() {
    using namespace drogon;

    add({Post, "/v1/trips", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        need_customer(c->who);
        std::string key = idempotency_key(c);
        if (auto id = co_await trip_for_key(c->who.id, key); !id.empty()) co_return co_await trip_view(id, "customer");
        Fields f(c->body);
        Search s = read_search(f);
        std::string method = f.choice("payment_method", {"card", "online", "cash"});
        Json::Value v;
        for (auto k : {"provider_id", "vehicle_id"})
            if (f.has(k)) {
                v[k] = f.text(k, 1, 36);
                if (!is_uuid(v[k].asString())) f.fail(k, "is not valid");
            }
        if (auto n = f.opt_text("note", 0, 500); n && !n->empty()) v["note"] = *n;
        if (f.has("photo_path")) {
            v["photo_path"] = f.text("photo_path", 42, 120);
            if (v["photo_path"].asString().rfind(c->who.id + "/", 0) != 0) f.fail("photo_path", "is not a photo you uploaded");
        }
        if (auto n = f.opt_text("destination_name", 0, 200)) v["destination_name"] = *n;
        double shown = f.has("expected_total_paise") ? f.number("expected_total_paise", 0, 1e10) : -1;
        f.done();
        co_await check_search(s, f);
        if (method != "cash" && !cards_available()) throw ApiError(422, "card_unavailable", "Card payment is not available yet. Choose cash.");
        auto owing = co_await db()->execSqlCoro("select t.id::text from public.trips t where t.customer_id = $1::uuid and not private.trip_is_open(t.status) and private.payment_due(t) > 0 limit 1", c->who.id);
        if (!owing.empty()) {
            Json::Value e;
            e["trip_id"] = owing[0][0].as<std::string>();
            throw ApiError(409, "payment_due", "Your last trip is not paid yet. Pay for it first, then ask for help.", e);
        }
        if (v.isMember("vehicle_id")) {
            auto r = co_await db()->execSqlCoro("select 1 from public.vehicles where id = $1::uuid and owner_id = $2::uuid and archived_at is null", v["vehicle_id"].asString(), c->who.id);
            if (r.empty()) f.fail("vehicle_id", "is not one of your vehicles");
            f.done();
        }
        s.preferred = v["provider_id"].asString();
        auto found = co_await find_providers(s);
        if (found.empty()) throw ApiError(409, "nobody_available", "No one near you can take this right now.");
        const Found* pick = &found[0];
        if (!s.preferred.empty()) {
            pick = nullptr;
            for (auto& x : found) if (x.row["id"].asString() == s.preferred) pick = &x;
            if (!pick) throw ApiError(409, "provider_unavailable", "That provider just became unavailable. Choose another.");
        }
        // The customer's figure never sets the price. It only stops us charging something they did not see.
        if (shown >= 0 && std::llround(shown) != pick->quote.total_paise) throw ApiError(409, "price_changed", "The price has just changed. Check the new price before you ask for help.");
        v["provider_id"] = pick->row["id"];
        v["quote"] = quote_json(pick->quote);
        v["service_id"] = s.service;
        if (!s.item.empty()) {
            v["item_id"] = s.item;
            v["quantity"] = s.quantity;
        }
        v["lat"] = s.at.lat;
        v["lng"] = s.at.lng;
        const City& city = city_at(s.at);
        v["city_id"] = city.id;
        v["address"] = city.describe(s.at);
        if (s.has_dest) {
            v["dest_lat"] = s.dest.lat;
            v["dest_lng"] = s.dest.lng;
            if (v["destination_name"].asString().empty()) v["destination_name"] = city.describe(s.dest);
        } else {
            v.removeMember("destination_name");
        }
        v["payment_method"] = method;
        auto id = co_await create_trip(c, key, v);
        co_return co_await trip_view(id, "customer");
    }, true, true});

    // Own trips, newest first. ?open=1 returns only those still running.
    add({Get, "/v1/trips", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        std::string cursor = c->query("cursor");
        if (!cursor.empty() && !is_uuid(cursor)) throw ApiError(422, "invalid_fields", "That page link is not valid.");
        std::string role = !c->who.driver_id.empty() ? "driver" : c->who.role == "provider" ? "provider" : "customer";
        std::string mine = role == "driver" ? c->who.driver_id : role == "provider" ? c->who.provider_id : c->who.id;
        auto rows = co_await json_row(db(), std::string("select coalesce(json_agg(x.j order by x.created_at desc, x.id desc), '[]') from (select t.id, t.created_at, ") + kTripJson + " as j" + kTripFrom +
            "where t." + role + "_id = $1::uuid and ($2 = '' or (t.created_at, t.id) < (select b.created_at, b.id from public.trips b where b.id = nullif($2, '')::uuid)) "
            "and ($3 = '' or private.trip_is_open(t.status)) order by t.created_at desc, t.id desc limit 21) x", mine, cursor, c->query("open"));
        Json::Value j;
        j["next_cursor"] = Json::Value();
        if (rows.size() > 20) {
            j["next_cursor"] = rows[19]["id"];
            rows.resize(20);
        }
        for (auto& t : rows) trim_for(t, role);
        j["trips"] = rows;
        co_return j;
    }});

    // The one to return to after a refresh, or null.
    add({Get, "/v1/trips/active", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        bool driving = !c->who.driver_id.empty();
        auto r = co_await db()->execSqlCoro("select id::text from public.trips where (customer_id = $1::uuid or driver_id = nullif($2, '')::uuid) and private.trip_is_open(status) limit 1",
                                            c->who.id, c->who.driver_id);
        Json::Value j;
        j["trip"] = r.empty() ? Json::Value() : co_await trip_view(r[0][0].as<std::string>(), driving ? "driver" : "customer");
        co_return j;
    }});

    add({Get, "/v1/trips/{id}", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        auto role = co_await role_in(c->id, c->who);
        co_return co_await trip_view(c->id, role);
    }});

    add({Get, "/v1/trips/{id}/cancellation", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        if (co_await role_in(c->id, c->who) != "customer") not_found();
        co_return co_await in_transaction([c](TxPtr tx) -> Task<Json::Value> { co_return co_await cancel_quote(tx, co_await lock_trip(tx, c->id)); });
    }});

    add({Post, "/v1/trips/{id}/cancel", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        std::string reason = f.opt_text("reason", 0, 300).value_or("");
        double shown = f.has("fee_paise") ? f.number("fee_paise", 0, 1e10) : 0;
        f.done();
        auto role = co_await role_in(c->id, c->who);
        if (role == "driver") throw ApiError(403, "forbidden", "Ask your provider to cancel or change the driver.");
        auto out = co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            Trip t = co_await lock_trip(tx, c->id);
            Json::Value j;
            Json::Value d;
            if (!reason.empty()) d["reason"] = reason;
            if (role == "customer") {
                if (t.status == State::CancelledByCustomer) co_return j;  // a repeated tap
                auto fee = co_await cancel_quote(tx, t);
                if (std::llround(shown) != fee["fee_paise"].asInt64()) throw ApiError(409, "fee_changed", "The cancellation fee has changed. Check it and confirm again.");
                co_await withdraw_offer(tx, t);
                co_await give_back_stock(tx, t);
                co_await tx->execSqlCoro("update public.trips set cancel_fee_paise = $2::bigint, cancel_reason = nullif($3, '') where id = $1::uuid", t.id, std::to_string(fee["fee_paise"].asInt64()), reason);
                co_await move(tx, t, State::CancelledByCustomer, Actor::Customer, c->who.id, d);
                co_return j;
            }
            if (t.provider != c->who.provider_id) not_found();
            if (!can_move(t.status, State::Searching, Actor::Provider, t.flow)) {
                co_await tx->execSqlCoro("update public.trips set cancel_reason = nullif($2, '') where id = $1::uuid", t.id, reason);
                co_await move(tx, t, State::CancelledByProvider, Actor::Provider, c->who.id, d);
                co_return j;
            }
            // Back to searching with a fresh time limit. The price stays the ceiling for whoever comes next.
            d["provider_id"] = t.provider;
            auto leaving = co_await tx->execSqlCoro("select 'user:' || user_id from public.drivers where id = nullif($1, '')::uuid and user_id is not null", t.driver);
            if (!leaving.empty()) touch_channel(tx, leaving[0][0].as<std::string>(), t.id);
            co_await tx->execSqlCoro("delete from public.trip_live where trip_id = $1::uuid", t.id);
            co_await give_back_stock(tx, t);
            co_await move(tx, t, State::Searching, Actor::Provider, c->who.id, d);
            co_await tx->execSqlCoro(R"(
                update public.trips set provider_id = null, driver_id = null, preferred_provider_id = null, eta_seconds = null, eta_distance_m = null, pin = $2, pin_attempts = 0,
                  search_deadline = clock_timestamp() + make_interval(secs => private.setting('search_seconds')::int) where id = $1::uuid)", t.id, random_pick("0123456789", 4));
            // Dropping a job counts against the acceptance rate that ranking uses.
            co_await tx->execSqlCoro("update public.providers set offers_accepted = greatest(0, offers_accepted - 1) where id = $1::uuid", c->who.provider_id);
            j["search"] = true;
            co_return j;
        });
        if (!out.isNull()) {
            co_await dispatch(c->id);
            co_return ok();
        }
        co_return co_await trip_view(c->id, role);
    }});

    // For a trip that cannot end by itself, such as one whose driver vanished. The customer pays nothing.
    add({Post, "/v1/admin/trips/{id}/end", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        std::string reason = f.text("reason", 3, 300);
        f.done();
        co_return co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            Trip t = co_await lock_trip(tx, c->id);
            if (!is_open(t.status)) throw ApiError(409, "wrong_state", "This trip has already ended.");
            co_await withdraw_offer(tx, t);
            co_await give_back_stock(tx, t);
            co_await tx->execSqlCoro("update public.trips set cancel_reason = $2 where id = $1::uuid", t.id, reason);
            Json::Value d;
            d["reason"] = reason;
            co_await move(tx, t, t.status <= State::Offered ? State::CancelledByCustomer : State::CancelledByProvider, Actor::Admin, c->who.id, d);
            co_await audit(tx, c, "trip.ended", "trip", t.id, d);
            co_return ok();
        });
    }});

    // Searching again makes a new trip at the price already agreed, so the first one keeps its history.
    add({Post, "/v1/trips/{id}/retry", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        need_customer(c->who);
        std::string key = "retry:" + c->id;
        if (auto id = co_await trip_for_key(c->who.id, key); !id.empty()) co_return co_await trip_view(id, "customer");
        auto v = co_await json_row(db(), R"(
            select json_strip_nulls(json_build_object('city_id', city_id, 'service_id', service_id, 'vehicle_id', vehicle_id, 'item_id', item_id, 'quantity', quantity,
              'lat', extensions.st_y(location::extensions.geometry), 'lng', extensions.st_x(location::extensions.geometry), 'address', address,
              'dest_lat', extensions.st_y(destination::extensions.geometry), 'dest_lng', extensions.st_x(destination::extensions.geometry), 'destination_name', destination_name,
              'note', note, 'photo_path', photo_path, 'quote', price, 'payment_method', payment_method, 'status', status, 'fresh', created_at > now() - interval '1 hour'))
            from public.trips where id = $1::uuid and customer_id = $2::uuid)", c->id, c->who.id);
        if (v.isNull()) not_found();
        if (v["status"].asString() != "no_provider_found") throw ApiError(409, "wrong_state", "This request cannot be tried again.");
        if (!v["fresh"].asBool()) throw ApiError(409, "quote_expired", "This price is more than an hour old. Start a new request.");
        auto id = co_await create_trip(c, key, v);
        co_return co_await trip_view(id, "customer");
    }, true, true});

    // After too many wrong tries the customer, not the driver, decides to go on.
    add({Post, "/v1/trips/{id}/pin", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        if (co_await role_in(c->id, c->who) != "customer") not_found();
        auto r = co_await db()->execSqlCoro("update public.trips set pin = $2, pin_attempts = 0, version = version + 1 where id = $1::uuid and pin_attempts >= 5 and private.trip_is_open(status)",
                                            c->id, random_pick("0123456789", 4));
        if (!r.affectedRows()) throw ApiError(409, "wrong_state", "Your PIN is still valid.");
        co_return co_await trip_view(c->id, "customer");
    }});

    // Everything the provider's work screen shows, in one request.
    add({Get, "/v1/provider/offers", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        Json::Value j;
        // Before accepting, the place is only roughly known: about 100 m, and no name or phone number.
        j["offers"] = co_await json_row(db(), R"(
            select coalesce(json_agg(json_build_object('id', o.id, 'trip_id', t.id, 'service_id', t.service_id, 'need', s.need, 'item', i.name, 'unit', i.unit, 'quantity', t.quantity,
              'address', t.address, 'lat', round(extensions.st_y(t.location::extensions.geometry)::numeric, 3), 'lng', round(extensions.st_x(t.location::extensions.geometry)::numeric, 3),
              'destination_name', t.destination_name, 'note', t.note, 'payment_method', t.payment_method, 'total_paise', o.total_paise, 'payout_paise', o.payout_paise,
              'distance_m', o.distance_m, 'eta_seconds', o.eta_seconds, 'expires_at', o.expires_at,
              'seconds_left', extract(epoch from o.expires_at - clock_timestamp())) order by o.expires_at), '[]')
            from public.trip_offers o join public.trips t on t.id = o.trip_id join public.services s on s.id = t.service_id left join public.service_items i on i.id = t.item_id
            where o.provider_id = $1::uuid and o.status = 'pending' and o.expires_at > clock_timestamp())", c->who.provider_id);
        auto jobs = co_await json_row(db(), std::string("select coalesce(json_agg(") + kTripJson + " order by t.created_at), '[]')" + kTripFrom +
            "where t.provider_id = $1::uuid and private.trip_is_open(t.status)", c->who.provider_id);
        for (auto& t : jobs) trim_for(t, "provider");
        j["jobs"] = jobs;
        j["drivers"] = co_await json_row(db(), R"(
            select coalesce(json_agg(json_build_object('id', d.id, 'name', d.display_name, 'online', d.online, 'vehicle_kind', d.vehicle_kind,
              'reachable', coalesce(l.received_at > now() - interval '2 minutes', false),
              'at', case when d.online and l.driver_id is not null then json_build_object('lat', extensions.st_y(l.location::extensions.geometry), 'lng', extensions.st_x(l.location::extensions.geometry),
                'heading', l.heading, 'seconds_ago', greatest(0, extract(epoch from now() - l.recorded_at))::int) end,
              'busy', exists (select 1 from public.trips t where t.driver_id = d.id and private.trip_is_open(t.status))) order by d.display_name), '[]')
            from public.drivers d left join public.driver_locations l on l.driver_id = d.id where d.provider_id = $1::uuid and d.active)", c->who.provider_id);
        co_return j;
    }});

    add({Post, "/v1/offers/{id}/accept", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        auto trip = co_await accept_offer(c->id, c->who.provider_id, c->who.id);
        co_return co_await trip_view(trip, "provider");
    }});
    add({Post, "/v1/offers/{id}/decline", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        co_await decline_offer(c->id, c->who.provider_id, c->who.id);
        co_return ok();
    }});

    add({Post, "/v1/trips/{id}/driver", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        std::string driver = f.has("driver_id") ? f.text("driver_id", 36, 36) : "";
        if (!driver.empty() && !is_uuid(driver)) f.fail("driver_id", "is not valid");
        f.done();
        co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            Trip t = co_await lock_trip(tx, c->id);
            if (t.provider != c->who.provider_id) not_found();
            if (!driver.empty() && t.driver == driver) co_return Json::Value();  // already theirs
            if (!co_await assign_driver(tx, t, driver, Actor::Provider, c->who.id)) throw ApiError(409, "no_free_driver", "None of your drivers is free and online.");
            co_return Json::Value();
        });
        co_return co_await trip_view(c->id, "provider");
    }});
}
}  // namespace api

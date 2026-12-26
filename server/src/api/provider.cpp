// Becoming a provider, and an approved provider's drivers.
#include <cmath>

#include "api/app.hpp"
#include "crypto.hpp"

namespace api {
namespace {
const char* kVehicle = "vehicle_kind";

std::string vehicle_kind(Fields& f) {
    return f.choice(kVehicle, {"scooter", "motorcycle", "van", "tow_truck", "ambulance", "car"});
}

}  // namespace

Task<Json::Value> own_provider(DbPtr c, std::string owner) {
    co_return co_await json_row(c, R"(
        select json_build_object('id', p.id, 'name', p.name, 'kind', p.kind, 'phone', p.phone, 'address', p.address, 'city_id', p.city_id,
          'lat', extensions.st_y(p.location::extensions.geometry), 'lng', extensions.st_x(p.location::extensions.geometry),
          'service_radius_m', p.service_radius_m, 'status', p.status, 'status_reason', p.status_reason, 'online', p.online, 'auto_assign', p.auto_assign,
          'opening_hours', p.opening_hours, 'open_now', private.open_now(p), 'commission_bps', coalesce(p.commission_bps, private.setting('commission_bps')::int),
          'services', (select coalesce(json_agg(service_id order by service_id), '[]') from public.provider_services where provider_id = p.id and active))
        from public.providers p where p.owner_id = $1::uuid)", owner);
}

namespace {
Task<Json::Value> catalogue(std::string provider) {
    co_return co_await json_row(db(), R"(
        select json_build_object(
          'services', (select coalesce(json_agg(json_build_object('id', s.id, 'name', s.name, 'base_paise', ps.base_paise, 'per_km_paise', ps.per_km_paise,
              'standard_base_paise', s.base_paise, 'standard_per_km_paise', s.per_km_paise) order by s.sort_order), '[]')
            from public.provider_services ps join public.services s on s.id = ps.service_id where ps.provider_id = $1::uuid and ps.active and s.category = 'roadside'),
          'items', (select coalesce(json_agg(json_build_object('id', i.id, 'name', i.name, 'unit', i.unit, 'price_paise', pi.price_paise, 'standard_price_paise', i.default_price_paise,
              'stock', coalesce(pi.stock, 0)) order by i.name desc), '[]')
            from public.provider_services ps join public.service_items i on i.service_id = ps.service_id and i.active
            left join public.provider_items pi on pi.provider_id = ps.provider_id and pi.item_id = i.id where ps.provider_id = $1::uuid and ps.active)))", provider);
}

Json::Value read_application(CtxPtr c) {
    Fields f(c->body);
    Json::Value v;
    v["kind"] = f.choice("kind", {"petrol_pump", "garage", "tow_company", "hospital", "other"});
    v["name"] = f.text("name", 2, 100);
    v["address"] = f.text("address", 3, 300);
    auto phone = f.phone("phone");
    if (!phone) f.fail("phone", "is required so customers and our team can reach you");
    else v["phone"] = *phone;
    v["lat"] = f.number("lat", -90, 90);
    v["lng"] = f.number("lng", -180, 180);
    v["service_radius_m"] = static_cast<int>(f.has("service_radius_m") ? f.number("service_radius_m", 500, 50000) : 10000);
    v["services"] = f.ids("services", 1, 20);
    f.done();
    return v;
}

// Shared by a first application ($3 null) and a corrected one.
Task<> save_services(TxPtr tx, std::string provider, Json::Value v) {
    co_await tx->execSqlCoro("delete from public.provider_services where provider_id = $1::uuid", provider);
    auto r = co_await tx->execSqlCoro(R"(
        insert into public.provider_services (provider_id, service_id)
        select $1::uuid, s.id from public.services s
        where s.active and s.id in (select jsonb_array_elements_text($2::jsonb)) and (s.category = 'roadside' or s.id = 'ambulance'))",
        provider, to_line(v["services"]));
    if (r.affectedRows() != v["services"].size()) {
        Json::Value e;
        e["services"] = "contains an option that is not available";
        throw ApiError(422, "invalid_fields", "Please check the highlighted fields.", e);
    }
}

Task<std::string> city_for(TxPtr tx, Json::Value v) {
    auto r = co_await tx->execSqlCoro(R"(
        select id from public.cities where active and extensions.st_covers(bounds,
          extensions.st_point(($1::jsonb ->> 'lng')::float8, ($1::jsonb ->> 'lat')::float8, 4326)::extensions.geography) limit 1)", to_line(v));
    if (r.empty()) {
        Json::Value e;
        e["location"] = "is outside the area we cover";
        throw ApiError(422, "outside_service_area", "We are not in that area yet.", e);
    }
    co_return r[0][0].as<std::string>();
}

Json::Value pending_invites_sql_result(const Json::Value& v) { return v.isNull() ? Json::Value(Json::arrayValue) : v; }
}  // namespace

void add_provider_routes() {
    using namespace drogon;

    add({Get, "/v1/provider", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        auto p = co_await own_provider(db(), c->who.id);
        if (p.isNull()) not_found();
        co_return p;
    }});

    add({Post, "/v1/provider", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        if (c->who.role != "customer") throw ApiError(409, "role_conflict", "This account already has another role. Use a separate account for your business.");
        if (!c->who.email_verified) throw ApiError(403, "email_not_verified", "Confirm your email address first.");
        if (!c->who.provider_id.empty()) throw ApiError(409, "already_applied", "You have already applied.");
        auto v = read_application(c);
        co_await in_transaction([c, v](TxPtr tx) -> Task<Json::Value> {
            auto city = co_await city_for(tx, v);
            auto r = co_await tx->execSqlCoro(R"(
                insert into public.providers (owner_id, city_id, kind, name, phone, address, location, service_radius_m)
                select $1::uuid, $2, (v ->> 'kind')::public.provider_kind, v ->> 'name', v ->> 'phone', v ->> 'address',
                  extensions.st_point((v ->> 'lng')::float8, (v ->> 'lat')::float8, 4326)::extensions.geography, (v ->> 'service_radius_m')::int
                from (select $3::jsonb as v) b returning id::text)", c->who.id, city, to_line(v));
            auto id = r[0][0].as<std::string>();
            co_await save_services(tx, id, v);
            co_await audit(tx, c, "provider.applied", "provider", id);
            co_return Json::Value();
        });
        c->status = 201;
        co_return co_await own_provider(db(), c->who.id);
    }});

    // Correct an application that is still pending or was rejected; it goes back to the review queue.
    add({Put, "/v1/provider/application", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        if (c->who.provider_id.empty()) not_found();
        auto v = read_application(c);
        co_await in_transaction([c, v](TxPtr tx) -> Task<Json::Value> {
            auto city = co_await city_for(tx, v);
            auto r = co_await tx->execSqlCoro(R"(
                update public.providers p set city_id = $2, kind = (v ->> 'kind')::public.provider_kind, name = v ->> 'name', phone = v ->> 'phone',
                  address = v ->> 'address', location = extensions.st_point((v ->> 'lng')::float8, (v ->> 'lat')::float8, 4326)::extensions.geography,
                  service_radius_m = (v ->> 'service_radius_m')::int, status = 'pending', status_reason = null, reviewed_by = null, reviewed_at = null
                from (select $3::jsonb as v) b where p.owner_id = $1::uuid and p.status in ('pending', 'rejected') returning p.id::text)",
                c->who.id, city, to_line(v));
            if (r.empty()) throw ApiError(409, "not_editable", "This application has already been decided.");
            auto id = r[0][0].as<std::string>();
            co_await save_services(tx, id, v);
            co_await audit(tx, c, "provider.resubmitted", "provider", id);
            co_return Json::Value();
        });
        co_return co_await own_provider(db(), c->who.id);
    }});

    add({Put, "/v1/provider/online", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        bool on = f.boolean("online");
        f.done();
        co_await db()->execSqlCoro("update public.providers set online = $2::boolean where id = $1::uuid and status = 'approved'",
                                   c->who.provider_id, std::string(on ? "true" : "false"));
        co_return co_await own_provider(db(), c->who.id);
    }});

    add({Put, "/v1/provider/assignment", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        bool on = f.boolean("auto_assign");
        f.done();
        co_await db()->execSqlCoro("update public.providers set auto_assign = $2::boolean where id = $1::uuid", c->who.provider_id, std::string(on ? "true" : "false"));
        co_return co_await own_provider(db(), c->who.id);
    }});

    add({Get, "/v1/provider/catalogue", Access::Provider, [](CtxPtr c) -> Task<Json::Value> { co_return co_await catalogue(c->who.provider_id); }});

    // Own prices and stock. A null price means the standard one. Open trips keep the price they were quoted.
    add({Put, "/v1/provider/catalogue", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        Json::Value v, errors(Json::objectValue);
        auto read = [&](const char* list, std::initializer_list<std::pair<const char*, double>> prices, bool stock) {
            v[list] = Json::arrayValue;
            const Json::Value& in = c->body[list];
            if (!in.isNull() && (!in.isArray() || in.size() > 50)) errors[list] = "is not a list";
            if (!in.isArray()) return;
            for (auto& row : in) {
                Fields f(row);
                Json::Value x;
                std::string id = f.text("id", 1, 41);
                x["id"] = id;
                for (auto& [k, most] : prices) x[k] = f.has(k) ? Json::Value(Json::Int64(std::llround(f.number(k, 0, most)))) : Json::Value();
                if (stock) x["stock"] = std::round(f.number("stock", 0, 100000) * 100) / 100;
                try { f.done(); } catch (const ApiError& e) {
                    for (auto& k : e.fields.getMemberNames()) errors[id + "." + k] = e.fields[k];
                }
                v[list].append(x);
            }
        };
        read("services", {{"base_paise", 1000000}, {"per_km_paise", 100000}}, false);
        read("items", {{"price_paise", 100000}}, true);
        if (!errors.empty()) throw ApiError(422, "invalid_fields", "Please check the highlighted fields.", errors);
        co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            auto s = co_await tx->execSqlCoro(R"(
                update public.provider_services ps set base_paise = x.base_paise, per_km_paise = x.per_km_paise
                from jsonb_to_recordset($2::jsonb) as x(id text, base_paise bigint, per_km_paise bigint)
                where ps.provider_id = $1::uuid and ps.service_id = x.id and ps.active)", c->who.provider_id, to_line(v["services"]));
            auto i = co_await tx->execSqlCoro(R"(
                insert into public.provider_items (provider_id, item_id, price_paise, stock)
                select $1::uuid, i.id, x.price_paise, x.stock from jsonb_to_recordset($2::jsonb) as x(id text, price_paise bigint, stock numeric)
                join public.service_items i on i.id = x.id and i.active
                join public.provider_services ps on ps.provider_id = $1::uuid and ps.service_id = i.service_id and ps.active
                on conflict (provider_id, item_id) do update set price_paise = excluded.price_paise, stock = excluded.stock)", c->who.provider_id, to_line(v["items"]));
            if (s.affectedRows() != v["services"].size() || i.affectedRows() != v["items"].size()) throw ApiError(422, "invalid_fields", "That is not something you offer.");
            co_await audit(tx, c, "provider.catalogue", "provider", c->who.provider_id, v);
            co_return Json::Value();
        });
        co_return co_await catalogue(c->who.provider_id);
    }});

    add({Get, "/v1/provider/drivers", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        Json::Value j;
        j["drivers"] = co_await json_row(db(), R"(
            select coalesce(json_agg(json_build_object('id', id, 'display_name', display_name, 'phone', phone, 'vehicle_kind', vehicle_kind,
              'vehicle_label', vehicle_label, 'plate', plate, 'online', online) order by display_name), '[]')
            from public.drivers where provider_id = $1::uuid and active)", c->who.provider_id);
        j["invites"] = pending_invites_sql_result(co_await json_row(db(), R"(
            select json_agg(json_build_object('id', id, 'email', email, 'vehicle_kind', vehicle_kind, 'expires_at', expires_at) order by created_at)
            from public.driver_invites where provider_id = $1::uuid and accepted_at is null and revoked_at is null and expires_at > now())", c->who.provider_id));
        co_return j;
    }});

    // Returns the link once. Only its hash is stored, and only the invited, verified email can use it.
    add({Post, "/v1/provider/invites", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        std::string email = f.email("email"), kind = vehicle_kind(f);
        f.done();
        if (email == c->who.email) throw ApiError(409, "own_email", "Invite a different email address. Your own account runs the business.");
        std::string token = random_token();
        auto out = co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            co_await tx->execSqlCoro("update public.driver_invites set revoked_at = now() where provider_id = $1::uuid and email = $2 "
                                     "and accepted_at is null and revoked_at is null", c->who.provider_id, email);
            auto j = co_await json_row(tx, R"(
                insert into public.driver_invites (provider_id, email, token_hash, vehicle_kind, expires_at)
                values ($1::uuid, $2, decode($3, 'hex'), $4, now() + interval '7 days')
                returning json_build_object('id', id, 'email', email, 'vehicle_kind', vehicle_kind, 'expires_at', expires_at))",
                c->who.provider_id, email, sha256_hex(token), kind);
            co_await audit(tx, c, "driver.invited", "driver_invite", j["id"].asString());
            co_return j;
        });
        out["link"] = config().app_url + "/invite#" + token;  // a fragment is never sent to servers or logged
        c->status = 201;
        co_return out;
    }});

    add({Delete, "/v1/provider/invites/{id}", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        auto r = co_await db()->execSqlCoro("update public.driver_invites set revoked_at = now() where id = $1::uuid and provider_id = $2::uuid "
                                            "and accepted_at is null and revoked_at is null", c->id, c->who.provider_id);
        if (!r.affectedRows()) not_found();
        Json::Value j;
        j["removed"] = true;
        co_return j;
    }});

    // Removing a driver keeps their history but ends their access at once.
    add({Delete, "/v1/provider/drivers/{id}", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        co_return co_await in_transaction([c](TxPtr tx) -> Task<Json::Value> {
            auto r = co_await tx->execSqlCoro("select user_id::text from public.drivers where id = $1::uuid and provider_id = $2::uuid and active for update",
                                              c->id, c->who.provider_id);
            if (r.empty()) not_found();
            auto busy = co_await tx->execSqlCoro("select 1 from public.trips where driver_id = $1::uuid and private.trip_is_open(status)", c->id);
            if (!busy.empty()) throw ApiError(409, "driver_busy", "This driver has an active job. Reassign or finish it first.");
            co_await tx->execSqlCoro("update public.drivers set active = false, online = false where id = $1::uuid", c->id);
            if (!r[0][0].isNull())
                co_await tx->execSqlCoro("update public.profiles set role = 'customer' where id = $1::uuid and role = 'driver'", r[0][0].as<std::string>());
            co_await audit(tx, c, "driver.removed", "driver", c->id);
            Json::Value j;
            j["removed"] = true;
            co_return j;
        });
    }});

    // The token travels in the body so it never reaches access logs.
    add({Post, "/v1/invites/accept", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        std::string token = f.text("token", 20, 100), name = f.text("display_name", 1, 80), label = f.text("vehicle_label", 0, 60);
        auto phone = f.phone("phone");
        auto plate = f.plate("plate");
        if (!phone) f.fail("phone", "is required so customers can reach you during a job");
        if (!plate) f.fail("plate", "is required so customers can recognise you");
        f.done();
        if (!c->who.email_verified) throw ApiError(403, "email_not_verified", "Confirm your email address first.");
        if (c->who.role == "driver") throw ApiError(409, "already_driver", "You are already a driver.");
        if (c->who.role != "customer" || !c->who.provider_id.empty())
            throw ApiError(409, "role_conflict", "This account already has another role. Use a separate account to drive.");
        Json::Value v;
        v["name"] = name;
        v["label"] = label;
        v["phone"] = *phone;
        v["plate"] = *plate;
        co_return co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            auto r = co_await tx->execSqlCoro(R"(
                select i.id::text, i.provider_id::text, i.email from public.driver_invites i join public.providers p on p.id = i.provider_id
                where i.token_hash = decode($1, 'hex') and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
                  and p.status = 'approved' for update of i)", sha256_hex(token));
            if (r.empty()) throw ApiError(410, "invite_invalid", "This invitation has expired or was already used. Ask for a new one.");
            std::string mine = c->who.email;
            for (char& ch : mine) if (ch >= 'A' && ch <= 'Z') ch += 32;
            if (r[0][2].as<std::string>() != mine)
                throw ApiError(403, "wrong_account", "This invitation was sent to a different email address.");
            // A returning driver gets their old record back, moved to the new provider.
            auto j = co_await json_row(tx, R"(
                insert into public.drivers (provider_id, user_id, display_name, phone, vehicle_kind, vehicle_label, plate)
                select i.provider_id, $2::uuid, v ->> 'name', v ->> 'phone', i.vehicle_kind, v ->> 'label', v ->> 'plate'
                from public.driver_invites i, (select $3::jsonb as v) b where i.id = $1::uuid
                on conflict (user_id) do update set provider_id = excluded.provider_id, display_name = excluded.display_name, phone = excluded.phone,
                  vehicle_kind = excluded.vehicle_kind, vehicle_label = excluded.vehicle_label, plate = excluded.plate, active = true, online = false
                returning json_build_object('driver_id', id, 'provider_id', provider_id))", r[0][0].as<std::string>(), c->who.id, to_line(v));
            co_await tx->execSqlCoro("update public.driver_invites set accepted_at = now(), accepted_by = $2::uuid where id = $1::uuid", r[0][0].as<std::string>(), c->who.id);
            auto up = co_await tx->execSqlCoro("update public.profiles set role = 'driver' where id = $1::uuid and role = 'customer'", c->who.id);
            if (!up.affectedRows()) throw ApiError(409, "role_conflict", "This account already has another role.");
            co_await audit(tx, c, "driver.joined", "driver", j["driver_id"].asString());
            co_return j;
        });
    }});
}
}  // namespace api

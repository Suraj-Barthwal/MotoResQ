// Around a trip: chat, share links, photos and ratings.
#include "api/notify.hpp"
#include "api/files.hpp"
#include "api/live.hpp"
#include "api/search.hpp"
#include "crypto.hpp"

namespace api {
// A photo the caller uploaded to their own folder: "<user id>/<name>.jpg". Checks that it is really there.
Task<std::string> own_photo(std::string path, std::string user, std::string bucket) {
    bool good = path.size() > 41 && path.size() <= 120 && path.rfind(user + "/", 0) == 0 && path.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789-.", 37) == std::string::npos;
    if (good) {
        auto r = co_await db()->execSqlCoro("select 1 from storage.objects where bucket_id = $1 and name = $2", bucket, path);
        good = !r.empty();
    }
    if (!good) {
        Json::Value e;
        e["path"] = "is not a photo you uploaded";
        throw ApiError(422, "invalid_fields", "That photo did not arrive. Send it again.", e);
    }
    co_return path;
}

// A link that works for ten minutes, so a private photo needs no public address.
Task<Json::Value> signed_link(std::string bucket, std::string path) {
    if (path.empty() || config().supabase_secret.empty()) co_return Json::Value();
    Json::Value body;
    body["expiresIn"] = 600;
    try {
        auto res = co_await supabase_call(drogon::Post, "/storage/v1/object/sign/" + bucket + "/" + path, body, 8.0);
        auto j = res->getJsonObject();
        if (res->getStatusCode() == drogon::k200OK && j && (*j)["signedURL"].isString()) co_return config().supabase_url + "/storage/v1" + (*j)["signedURL"].asString();
    } catch (const std::exception&) {
    }
    log_event("error", "could not sign a file link");
    co_return Json::Value();
}

namespace {
// Messages count from when this provider accepted, so a provider who takes over does not read what was said to the last one.
Task<Json::Value> messages(std::string trip, std::string role, std::string only) {
    co_return co_await json_row(db(), R"(
        select coalesce(json_agg(json_build_object('id', m.id, 'from', case when m.sender_id = t.customer_id then 'customer' when m.sender_id = d.user_id then 'driver' else 'provider' end,
          'body', m.body, 'client_id', m.client_id, 'created_at', m.created_at) order by m.created_at, m.id), '[]')
        from public.trips t join public.messages m on m.trip_id = t.id left join public.drivers d on d.id = t.driver_id
        where t.id = $1::uuid and ($2 = 'customer' or m.created_at >= t.accepted_at) and ($3 = '' or m.id = nullif($3, '')::uuid))", trip, role, only);
}

const char* kSubjects[] = {"provider", "driver"};
}  // namespace

void add_talk_routes() {
    using namespace drogon;

    add({Get, "/v1/trips/{id}/messages", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        auto role = co_await role_in(c->id, c->who);
        Json::Value j;
        j["messages"] = co_await messages(c->id, role, "");
        co_return j;
    }});

    add({Post, "/v1/trips/{id}/messages", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        std::string body = f.text("body", 1, 1000), key = f.text("client_id", 8, 80);
        f.done();
        auto role = co_await role_in(c->id, c->who);
        auto open = co_await db()->execSqlCoro("select private.trip_is_open(status) and provider_id is not null from public.trips where id = $1::uuid", c->id);
        if (!open[0][0].as<bool>()) throw ApiError(409, "chat_closed", "You can only send messages while a helper is on this request.");
        auto r = co_await db()->execSqlCoro(R"(
            insert into public.messages (trip_id, sender_id, body, client_id) values ($1::uuid, $2::uuid, $3, $4)
            on conflict (trip_id, sender_id, client_id) do nothing returning id::text)", c->id, c->who.id, body, key);
        bool fresh = !r.empty();
        if (!fresh) r = co_await db()->execSqlCoro("select id::text from public.messages where trip_id = $1::uuid and sender_id = $2::uuid and client_id = $3", c->id, c->who.id, key);
        auto list = co_await messages(c->id, "customer", r[0][0].as<std::string>());
        if (fresh) {
            c->status = 201;
            Json::Value j;
            j["trip_id"] = c->id;
            j["message"] = list[0];
            broadcast(co_await channels(c->id), "message", j);
            Json::Value d;
            d["from"] = list[0]["from"];
            d["text"] = body.size() > 160 ? "" : body;  // never cut inside a character
            const std::string trip = c->id, sender = c->who.id;
            co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
                auto to = co_await tx->execSqlCoro("select x::text from (select t.customer_id as x from public.trips t where t.id = $1::uuid union select p.owner_id from public.trips t join public.providers p on p.id = t.provider_id "
                                                   "where t.id = $1::uuid and p.owner_id is not null union select d.user_id from public.trips t join public.drivers d on d.id = t.driver_id where t.id = $1::uuid and d.user_id is not null) y where x::text <> $2", trip, sender);
                for (auto x : to) co_await notify(tx, x[0].as<std::string>(), "message", trip, d);
                co_return Json::Value();
            });
        }
        co_return list[0];
    }});

    // The link carries its token after "#", which browsers never send to a server or to another site.
    add({Post, "/v1/trips/{id}/share", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        if (co_await role_in(c->id, c->who) != "customer") not_found();
        std::string token = random_token();
        auto r = co_await json_row(db(), R"(
            insert into public.share_links (trip_id, token_hash, created_by, expires_at)
            select t.id, decode($2, 'hex'), $3::uuid, now() + interval '12 hours' from public.trips t where t.id = $1::uuid and private.trip_is_open(t.status)
            returning json_build_object('expires_at', expires_at))", c->id, sha256_hex(token), c->who.id);
        if (r.isNull()) throw ApiError(409, "wrong_state", "This request has ended, so there is nothing to follow.");
        r["url"] = config().app_url + "/share#" + token;
        c->status = 201;
        co_return r;
    }});
    add({Delete, "/v1/trips/{id}/share", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        if (co_await role_in(c->id, c->who) != "customer") not_found();
        auto r = co_await db()->execSqlCoro("update public.share_links set revoked_at = now() where trip_id = $1::uuid and revoked_at is null", c->id);
        Json::Value j;
        j["stopped"] = Json::UInt64(r.affectedRows());
        co_return j;
    }});

    // Enough to follow someone's trip and recognise the vehicle. No phone numbers, prices, notes, chat or PIN.
    add({Post, "/v1/share/view", Access::Public, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        std::string token = f.text("token", 20, 100);
        f.done();
        auto j = co_await json_row(db(), R"(
            select json_build_object('status', t.status, 'need', s.need, 'customer_name', split_part(c.full_name, ' ', 1), 'provider_name', p.name, 'ended_at', t.ended_at,
              'driver', case when d.id is not null and o.is_open then json_build_object('name', d.display_name, 'vehicle_kind', d.vehicle_kind, 'vehicle_label', d.vehicle_label, 'plate', d.plate) end,
              'at', case when o.is_open then json_build_object('lat', extensions.st_y(t.location::extensions.geometry), 'lng', extensions.st_x(t.location::extensions.geometry), 'address', t.address) end,
              'destination', case when o.is_open and t.destination is not null then json_build_object('lat', extensions.st_y(t.destination::extensions.geometry), 'lng', extensions.st_x(t.destination::extensions.geometry), 'name', t.destination_name) end,
              'live', case when o.is_open and dl.driver_id is not null then json_build_object('lat', extensions.st_y(dl.location::extensions.geometry), 'lng', extensions.st_x(dl.location::extensions.geometry),
                'heading', dl.heading, 'seconds_ago', greatest(0, extract(epoch from now() - dl.received_at))::int, 'leg', l.leg, 'eta_seconds', l.eta_seconds, 'distance_m', l.distance_m,
                'polyline', l.route, 'polyline_after', l.route_after) end)
            from public.share_links k join public.trips t on t.id = k.trip_id join public.services s on s.id = t.service_id join public.profiles c on c.id = t.customer_id
            cross join lateral (select private.trip_is_open(t.status) as is_open) o
            left join public.providers p on p.id = t.provider_id left join public.drivers d on d.id = t.driver_id
            left join public.driver_locations dl on dl.driver_id = t.driver_id left join public.trip_live l on l.trip_id = t.id and l.driver_id = t.driver_id
            where k.token_hash = decode($1, 'hex') and k.revoked_at is null and k.expires_at > now() and coalesce(t.ended_at > now() - interval '1 hour', true))", sha256_hex(token));
        if (j.isNull()) throw ApiError(404, "link_ended", "This link has ended. Ask for a new one.");
        co_return j;
    }});

    // The customer shows the problem, the driver shows the finished work.
    add({Post, "/v1/trips/{id}/photo", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        std::string path = f.text("path", 1, 120);
        f.done();
        auto role = co_await role_in(c->id, c->who);
        if (role == "provider") throw ApiError(403, "forbidden", "Only the customer and the driver add photos.");
        path = co_await own_photo(path, c->who.id, "trip-photos");
        co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            Trip t = co_await lock_trip(tx, c->id);
            bool allowed = role == "customer" ? is_open(t.status) && t.status <= State::Arrived : t.driver == c->who.driver_id && t.status >= State::Arrived && is_open(t.status);
            if (!allowed) throw ApiError(409, "wrong_state", "A photo cannot be added at this stage.");
            co_await tx->execSqlCoro(role == "customer" ? "update public.trips set photo_path = $2 where id = $1::uuid" : "update public.trips set proof_photo_path = $2 where id = $1::uuid", t.id, path);
            touch(tx, t.id);
            co_return Json::Value();
        });
        co_return co_await trip_view(c->id, role);
    }});
    add({Get, "/v1/trips/{id}/photos", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        auto role = co_await role_in(c->id, c->who);
        auto r = co_await db()->execSqlCoro("select coalesce(t.photo_path, ''), coalesce(t.proof_photo_path, ''), coalesce(d.photo_path, ''), private.trip_is_open(t.status) "
                                            "from public.trips t left join public.drivers d on d.id = t.driver_id where t.id = $1::uuid", c->id);
        // A photo of the breakdown can give away where someone was, so helpers lose it when the trip ends.
        bool open = r[0][3].as<bool>();
        Json::Value j;
        j["problem"] = open || role == "customer" ? co_await signed_link("trip-photos", r[0][0].as<std::string>()) : Json::Value();
        j["proof"] = co_await signed_link("trip-photos", r[0][1].as<std::string>());
        j["driver"] = co_await signed_link("avatars", r[0][2].as<std::string>());
        co_return j;
    }});
    add({Put, "/v1/driver/photo", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        if (c->who.driver_id.empty()) throw ApiError(403, "forbidden", "This needs a driver account.");
        Fields f(c->body);
        std::string path = f.text("path", 1, 120);
        f.done();
        path = co_await own_photo(path, c->who.id, "avatars");
        co_await db()->execSqlCoro("update public.drivers set photo_path = $2 where id = $1::uuid", c->who.driver_id, path);
        Json::Value j;
        j["photo"] = co_await signed_link("avatars", path);
        co_return j;
    }});

    // The customer's stars go to the driver and the provider; theirs go to the customer. Once each, within a week.
    add({Post, "/v1/trips/{id}/ratings", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        int stars = static_cast<int>(f.number("stars", 1, 5));
        if (f.has("stars") && c->body["stars"].asDouble() != stars) f.fail("stars", "must be a whole number");
        std::string comment = f.opt_text("comment", 0, 500).value_or("");
        f.done();
        auto role = co_await role_in(c->id, c->who);
        co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            Trip t = co_await lock_trip(tx, c->id);
            auto fresh = co_await tx->execSqlCoro("select status = 'completed' and ended_at > now() - interval '7 days' from public.trips where id = $1::uuid", t.id);
            if (!fresh[0][0].as<bool>()) throw ApiError(409, "cannot_rate", "You can rate a finished job for 7 days.");
            auto give = [&](std::string subject, std::string table, std::string id) -> Task<> {
                auto r = co_await tx->execSqlCoro("insert into public.ratings (trip_id, rater_id, subject, stars, comment) values ($1::uuid, $2::uuid, $3, $4::int, nullif($5, '')) "
                                                  "on conflict (trip_id, rater_id, subject) do nothing", t.id, c->who.id, subject, std::to_string(stars), comment);
                if (r.affectedRows()) co_await tx->execSqlCoro("update public." + table + " set rating_sum = rating_sum + $2::int, rating_count = rating_count + 1 where id = $1::uuid", id, std::to_string(stars));
            };
            if (role != "customer") {
                co_await give("customer", "profiles", t.customer);
                co_return Json::Value();
            }
            co_await give(kSubjects[0], "providers", t.provider);
            co_await give(kSubjects[1], "drivers", t.driver);
            co_return Json::Value();
        });
        co_return co_await trip_view(c->id, role);
    }});
}
}  // namespace api

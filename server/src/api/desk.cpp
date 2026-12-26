// A provider's own details, documents and ratings, and problems that people report after a trip.
#include "api/files.hpp"
#include "api/trips.hpp"

namespace api {
namespace {
Task<Json::Value> documents(std::string provider) {
    auto rows = co_await json_row(db(), R"(
        select coalesce(json_agg(json_build_object('id', id, 'kind', kind, 'status', status, 'note', note, 'uploaded_at', uploaded_at, 'path', storage_path) order by uploaded_at), '[]')
        from public.provider_documents where provider_id = $1::uuid)", provider);
    for (auto& d : rows) {
        d["link"] = co_await signed_link("provider-documents", d["path"].asString());
        d["pdf"] = d["path"].asString().ends_with(".pdf");
        d.removeMember("path");
    }
    Json::Value j;
    j["documents"] = rows;
    co_return j;
}
void need_business(const CtxPtr& c) {
    if (c->who.provider_id.empty()) not_found();
}
}  // namespace

void add_desk_routes() {
    using namespace drogon;

    // What an approved provider may change alone. A new name or address needs another review, so those are left out.
    add({Put, "/v1/provider/profile", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        Json::Value v;
        auto phone = f.phone("phone");
        if (!phone) f.fail("phone", "is required so customers and our team can reach you");
        else v["phone"] = *phone;
        v["radius"] = static_cast<int>(f.number("service_radius_m", 500, 50000));
        v["services"] = f.ids("services", 1, 20);
        v["hours"] = c->body["opening_hours"];
        if (!is_hours(v["hours"])) f.fail("opening_hours", "need at least one open day with times like 09:00");
        f.done();
        co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            co_await tx->execSqlCoro(R"(
                update public.providers p set phone = v ->> 'phone', service_radius_m = (v ->> 'radius')::int, opening_hours = v -> 'hours'
                from (select $2::jsonb as v) b where p.id = $1::uuid)", c->who.provider_id, to_line(v));
            // Switching a service off keeps its prices for later.
            co_await tx->execSqlCoro("update public.provider_services set active = false where provider_id = $1::uuid", c->who.provider_id);
            auto r = co_await tx->execSqlCoro(R"(
                insert into public.provider_services (provider_id, service_id)
                select $1::uuid, s.id from public.services s where s.id in (select jsonb_array_elements_text($2::jsonb)) and (s.category = 'roadside' or s.id = 'ambulance')
                on conflict (provider_id, service_id) do update set active = true)", c->who.provider_id, to_line(v["services"]));
            if (r.affectedRows() != v["services"].size()) {
                Json::Value e;
                e["services"] = "contains an option that is not available";
                throw ApiError(422, "invalid_fields", "Please check the highlighted fields.", e);
            }
            co_await audit(tx, c, "provider.profile", "provider", c->who.provider_id, v);
            co_return Json::Value();
        });
        co_return co_await own_provider(db(), c->who.id);
    }});

    // Documents are open to applicants too: that is when they are needed most.
    add({Get, "/v1/provider/documents", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        need_business(c);
        co_return co_await documents(c->who.provider_id);
    }});
    add({Post, "/v1/provider/documents", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        need_business(c);
        Fields f(c->body);
        std::string kind = f.choice("kind", {"business_registration", "gst", "licence", "identity", "insurance", "other"});
        std::string path = f.text("path", 1, 120);
        f.done();
        path = co_await own_photo(path, c->who.id, "provider-documents");
        co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            co_await tx->execSqlCoro("select 1 from public.providers where id = $1::uuid for update", c->who.provider_id);
            auto n = co_await tx->execSqlCoro("select count(*) from public.provider_documents where provider_id = $1::uuid", c->who.provider_id);
            if (n[0][0].as<int>() >= 12) throw ApiError(409, "too_many", "You can keep up to 12 documents. Remove one first.");
            auto r = co_await tx->execSqlCoro("insert into public.provider_documents (provider_id, kind, storage_path) values ($1::uuid, $2, $3) on conflict do nothing returning id::text", c->who.provider_id, kind, path);
            if (!r.empty()) co_await audit(tx, c, "document.added", "provider", c->who.provider_id, r[0][0].as<std::string>());
            co_return Json::Value();
        });
        c->status = 201;
        co_return co_await documents(c->who.provider_id);
    }});
    // An accepted document is part of why the business was approved, so it stays.
    add({Delete, "/v1/provider/documents/{id}", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        need_business(c);
        auto r = co_await db()->execSqlCoro("delete from public.provider_documents where id = $1::uuid and provider_id = $2::uuid and status <> 'accepted' returning storage_path", c->id, c->who.provider_id);
        if (r.empty()) throw ApiError(409, "not_removable", "Accepted documents cannot be removed.");
        try {
            auto res = co_await supabase_call(Delete, "/storage/v1/object/provider-documents/" + r[0][0].as<std::string>(), Json::nullValue, 8.0);
            if (res->getStatusCode() != k200OK) throw std::runtime_error("status " + std::to_string(static_cast<int>(res->getStatusCode())));
        } catch (const std::exception& e) {
            Json::Value x;
            x["path"] = r[0][0].as<std::string>();
            x["error"] = e.what();
            log_event("error", "a removed document is still in storage", x);
        }
        co_return co_await documents(c->who.provider_id);
    }});

    add({Get, "/v1/provider/ratings", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        co_return co_await json_row(db(), R"(
            select json_build_object('average', case when p.rating_count > 0 then round(p.rating_sum::numeric / p.rating_count, 1) end, 'count', p.rating_count,
              'offers', p.offers_received, 'accepted', p.offers_accepted,
              'stars', (select json_agg((select count(*) from public.ratings r join public.trips t on t.id = r.trip_id where t.provider_id = p.id and r.subject = 'provider' and r.stars = n) order by n desc) from generate_series(1, 5) n),
              'latest', (select coalesce(json_agg(x), '[]') from (
                select r.stars, r.comment, r.created_at, t.code, d.display_name as driver from public.ratings r join public.trips t on t.id = r.trip_id left join public.drivers d on d.id = t.driver_id
                where t.provider_id = p.id and r.subject = 'provider' order by r.created_at desc limit 20) x))
            from public.providers p where p.id = $1::uuid)", c->who.provider_id);
    }});

    add({Post, "/v1/trips/{id}/report", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        std::string reason = f.choice("reason", {"price", "quality", "behaviour", "no_show", "damage", "payment", "other"}), body = f.text("body", 3, 1000);
        f.done();
        auto role = co_await role_in(c->id, c->who);
        if (role == "driver") throw ApiError(403, "forbidden", "Ask your provider to report this.");
        auto can = co_await db()->execSqlCoro("select not private.trip_is_open(status) and provider_id is not null and ended_at > now() - interval '30 days' from public.trips where id = $1::uuid", c->id);
        if (!can[0][0].as<bool>()) throw ApiError(409, "cannot_report", "You can report a problem for 30 days after a trip with a helper has ended.");
        auto r = co_await db()->execSqlCoro("insert into public.trip_reports (trip_id, opened_by, role, reason, body) values ($1::uuid, $2::uuid, $3, $4, $5) on conflict do nothing", c->id, c->who.id, role, reason, body);
        if (!r.affectedRows()) throw ApiError(409, "already_reported", "We already have your report and will answer it.");
        c->status = 201;
        co_return co_await trip_view(c->id, role);
    }});
}
}  // namespace api

// Provider review, suspensions and admin access. Every change is written to the audit log.
#include "api/notify.hpp"
#include "api/app.hpp"

namespace api {
namespace {
std::string page_offset(const CtxPtr& c) {
    std::string s = c->query("offset");
    if (s.empty() || s.size() > 6 || s.find_first_not_of("0123456789") != std::string::npos) return "0";
    return s;
}
}  // namespace

void add_admin_routes() {
    using namespace drogon;

    add({Get, "/v1/admin/providers", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        std::string status = c->query("status");
        if (status != "pending" && status != "approved" && status != "rejected" && status != "suspended")
            throw ApiError(400, "bad_status", "Choose pending, approved, rejected or suspended.");
        Json::Value j;
        j["providers"] = co_await json_row(db(), R"(
            select coalesce(json_agg(x), '[]') from (
              select p.id, p.name, p.kind, p.phone, p.address, p.status, p.status_reason, p.is_demo, p.created_at, p.service_radius_m,
                extensions.st_y(p.location::extensions.geometry) as lat, extensions.st_x(p.location::extensions.geometry) as lng,
                u.email as owner_email, o.full_name as owner_name,
                (select coalesce(json_agg(service_id order by service_id), '[]') from public.provider_services where provider_id = p.id and active) as services,
                (select count(*) from public.provider_documents where provider_id = p.id) as documents,
                (select count(*) from public.provider_documents where provider_id = p.id and status = 'pending') as documents_waiting,
                p.online, p.commission_bps, case when p.rating_count > 0 then round(p.rating_sum::numeric / p.rating_count, 1) end as rating, p.rating_count, p.offers_received, p.offers_accepted
              from public.providers p left join public.profiles o on o.id = p.owner_id left join auth.users u on u.id = p.owner_id
              where p.status = $1::public.provider_status order by p.created_at limit 50 offset $2::int) x)", status, page_offset(c));
        co_return j;
    }});

    add({Post, "/v1/admin/providers/{id}/review", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        std::string decision = f.choice("decision", {"approve", "reject", "suspend", "reinstate"});
        bool needs_reason = decision == "reject" || decision == "suspend";
        std::string reason = f.text("reason", needs_reason ? 3 : 0, 300);
        f.done();
        co_return co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            auto r = co_await tx->execSqlCoro("select status::text, owner_id::text from public.providers where id = $1::uuid for update", c->id);
            if (r.empty()) not_found();
            std::string from = r[0][0].as<std::string>();
            std::string to = decision == "approve" && from == "pending" ? "approved"
                : decision == "reject" && from == "pending" ? "rejected"
                : decision == "suspend" && from == "approved" ? "suspended"
                : decision == "reinstate" && from == "suspended" ? "approved" : "";
            if (to.empty()) throw ApiError(409, "wrong_state", "This provider is " + from + ", so that action does not apply.");
            if (to == "approved" && !r[0][1].isNull()) {
                // Approval is the only place where an account becomes a provider.
                auto up = co_await tx->execSqlCoro("update public.profiles set role = 'provider' where id = $1::uuid and role in ('customer', 'provider')",
                                                   r[0][1].as<std::string>());
                if (!up.affectedRows()) throw ApiError(409, "role_conflict", "The owner now has another role.");
            }
            auto j = co_await json_row(tx, R"(
                update public.providers set status = $2::public.provider_status, status_reason = nullif($3, ''), online = false,
                  reviewed_by = $4::uuid, reviewed_at = now()
                where id = $1::uuid returning json_build_object('id', id, 'status', status, 'status_reason', status_reason))", c->id, to, reason, c->who.id);
            Json::Value d;
            d["from"] = from;
            d["to"] = to;
            if (!reason.empty()) d["reason"] = reason;
            co_await audit(tx, c, "provider." + decision, "provider", c->id, d);
            if (!r[0][1].isNull()) co_await notify(tx, r[0][1].as<std::string>(), "provider_" + to, "", d);
            co_return j;
        });
    }});

    add({Get, "/v1/admin/users", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        std::string q = trim(c->query("q"));
        if (!is_utf8(q) || q.size() > 100) throw ApiError(400, "bad_query", "That search is not valid.");
        Json::Value j;
        j["users"] = co_await json_row(db(), R"(
            select coalesce(json_agg(x), '[]') from (
              select p.id, u.email, p.full_name, p.phone, p.role, p.suspended_at, p.suspended_reason, p.created_at
              from public.profiles p join auth.users u on u.id = p.id
              where $1 = '' or strpos(lower(coalesce(u.email, '')), lower($1)) > 0 or strpos(lower(p.full_name), lower($1)) > 0
              order by p.created_at desc limit 50 offset $2::int) x)", q, page_offset(c));
        co_return j;
    }});

    add({Post, "/v1/admin/users/{id}/suspension", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        bool on = f.boolean("suspended");
        std::string reason = f.text("reason", on ? 3 : 0, 300);
        f.done();
        if (c->id == c->who.id) throw ApiError(409, "own_account", "You cannot suspend yourself.");
        co_return co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            auto j = co_await json_row(tx, R"(
                update public.profiles set suspended_at = case when $2::boolean then now() end, suspended_reason = case when $2::boolean then $3 end
                where id = $1::uuid returning json_build_object('id', id, 'suspended_at', suspended_at))", c->id, std::string(on ? "true" : "false"), reason);
            if (j.isNull()) not_found();
            if (on) {
                co_await tx->execSqlCoro("update public.providers set online = false where owner_id = $1::uuid", c->id);
                co_await tx->execSqlCoro("update public.drivers set online = false where user_id = $1::uuid", c->id);
            }
            Json::Value d;
            if (!reason.empty()) d["reason"] = reason;
            co_await audit(tx, c, on ? "user.suspended" : "user.reinstated", "profile", c->id, d);
            co_return j;
        });
    }});

    add({Post, "/v1/admin/users/{id}/admin", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        bool on = f.boolean("admin");
        f.done();
        if (c->id == c->who.id) throw ApiError(409, "own_account", "Another admin has to change your access.");
        co_return co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            auto j = co_await json_row(tx, R"(
                update public.profiles p set role = case when $2::boolean then 'admin' else 'customer' end::public.user_role
                where p.id = $1::uuid and p.role = case when $2::boolean then 'customer' else 'admin' end::public.user_role
                  and not exists (select 1 from public.providers where owner_id = p.id)
                returning json_build_object('id', id, 'role', role))", c->id, std::string(on ? "true" : "false"));
            if (j.isNull()) throw ApiError(409, "role_conflict", "Only a plain customer account can be made an admin.");
            co_await audit(tx, c, on ? "admin.granted" : "admin.revoked", "profile", c->id);
            co_return j;
        });
    }});
}
}  // namespace api

// The signed-in person's own profile and vehicles.
#include "api/app.hpp"

namespace api {
namespace {
Task<Json::Value> me(std::string id) {
    co_return co_await json_row(db(), R"(
        select json_build_object(
          'id', p.id, 'email', u.email, 'email_verified', u.email_confirmed_at is not null or u.phone_confirmed_at is not null,
          'role', p.role, 'full_name', p.full_name, 'phone', p.phone, 'locale', p.locale,
          'provider', (select json_build_object('id', v.id, 'name', v.name, 'status', v.status, 'status_reason', v.status_reason, 'online', v.online)
                       from public.providers v where v.owner_id = p.id),
          'driver', (select json_build_object('id', d.id, 'online', d.online, 'provider_id', d.provider_id, 'provider_name', v.name)
                     from public.drivers d join public.providers v on v.id = d.provider_id where d.user_id = p.id and d.active))
        from public.profiles p join auth.users u on u.id = p.id where p.id = $1::uuid)", id);
}
}  // namespace

void add_me_routes() {
    using namespace drogon;
    add({Get, "/v1/me", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> { co_return co_await me(c->who.id); }});

    add({Patch, "/v1/me", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        Json::Value set(Json::objectValue);
        if (f.has("full_name")) set["full_name"] = f.text("full_name", 1, 80);
        if (f.has("locale")) set["locale"] = f.choice("locale", {"en", "hi"});
        if (c->body.isMember("phone")) {
            auto p = f.phone("phone");
            set["phone"] = p ? Json::Value(*p) : Json::Value();
        }
        f.done();
        co_await db()->execSqlCoro(R"(
            update public.profiles set full_name = coalesce($2::jsonb ->> 'full_name', full_name),
              locale = coalesce($2::jsonb ->> 'locale', locale),
              phone = case when $2::jsonb ? 'phone' then $2::jsonb ->> 'phone' else phone end
            where id = $1::uuid)", c->who.id, to_line(set));
        co_return co_await me(c->who.id);
    }});

    add({Get, "/v1/me/vehicles", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        Json::Value j;
        j["vehicles"] = co_await json_row(db(), R"(
            select coalesce(json_agg(json_build_object('id', id, 'kind', kind, 'label', label, 'plate', plate, 'fuel', fuel) order by created_at), '[]')
            from public.vehicles where owner_id = $1::uuid and archived_at is null)", c->who.id);
        co_return j;
    }});

    add({Post, "/v1/me/vehicles", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        Json::Value v;
        v["kind"] = f.choice("kind", {"car", "motorcycle", "scooter", "auto", "van", "truck", "other"});
        v["label"] = f.text("label", 1, 60);
        if (auto p = f.plate("plate")) v["plate"] = *p;
        if (f.has("fuel")) v["fuel"] = f.choice("fuel", {"petrol", "diesel", "cng", "electric"});
        f.done();
        // The count is checked in the same statement, so the limit holds for all but truly simultaneous adds.
        auto out = co_await json_row(db(), R"(
            insert into public.vehicles (owner_id, kind, label, plate, fuel)
            select $1::uuid, v ->> 'kind', v ->> 'label', v ->> 'plate', v ->> 'fuel' from (select $2::jsonb as v) b
            where (select count(*) from public.vehicles where owner_id = $1::uuid and archived_at is null) < 10
            returning json_build_object('id', id, 'kind', kind, 'label', label, 'plate', plate, 'fuel', fuel))", c->who.id, to_line(v));
        if (out.isNull()) throw ApiError(409, "limit_reached", "You can save up to 10 vehicles. Remove one first.");
        c->status = 201;
        co_return out;
    }});

    add({Delete, "/v1/me/vehicles/{id}", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        auto r = co_await db()->execSqlCoro(
            "update public.vehicles set archived_at = now() where id = $1::uuid and owner_id = $2::uuid and archived_at is null", c->id, c->who.id);
        if (!r.affectedRows()) not_found();
        Json::Value j;
        j["removed"] = true;
        co_return j;
    }});
}
}  // namespace api

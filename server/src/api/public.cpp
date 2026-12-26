// Endpoints that work without an account.
#include "api/payments.hpp"

namespace api {
void add_public_routes() {
    using namespace drogon;
    // Liveness only: a short database outage must not make the host restart a healthy process.
    add({Get, "/health", Access::Public, [](CtxPtr) -> Task<Json::Value> {
        Json::Value j;
        j["ok"] = true;
        co_return j;
    }});
    add({Get, "/ready", Access::Public, [](CtxPtr c) -> Task<Json::Value> {
        Json::Value j;
        bool up = true;
        try { co_await db()->execSqlCoro("select 1"); } catch (const orm::DrogonDbException&) { up = false; }
        j["database"] = up;
        if (!up) c->status = 503;
        co_return j;
    }});
    add({Get, "/v1/services", Access::Public, [](CtxPtr) -> Task<Json::Value> {
        Json::Value j;
        j["cards"] = cards_available();
        j["services"] = co_await json_row(db(), R"(
            select coalesce(json_agg(x order by x.sort_order), '[]') from (
              select s.id, s.category, s.need, s.name, s.description, s.helpline, s.needs_pickup, s.transports_to,
                     s.base_paise, s.per_km_paise, s.sort_order,
                     coalesce((select json_agg(json_build_object('id', i.id, 'name', i.name, 'unit', i.unit,
                                 'default_price_paise', i.default_price_paise, 'max_quantity', i.max_quantity) order by i.name desc)
                               from public.service_items i where i.service_id = s.id and i.active), '[]') as items
              from public.services s where s.active) x)");
        co_return j;
    }});
}
}  // namespace api

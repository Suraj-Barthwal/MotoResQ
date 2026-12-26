// What an admin needs to run the service: the live view, every trip, reports, services, settings, commission and figures.
#include <cmath>

#include "api/notify.hpp"
#include "api/files.hpp"
#include "api/live.hpp"

namespace api {
namespace {
std::string yes(bool b) { return b ? "true" : "false"; }

Task<Json::Value> all_services() {
    Json::Value j;
    j["services"] = co_await json_row(db(), R"(
        select coalesce(json_agg(json_build_object('id', s.id, 'category', s.category, 'need', s.need, 'name', s.name, 'description', s.description, 'helpline', s.helpline,
          'base_paise', s.base_paise, 'per_km_paise', s.per_km_paise, 'active', s.active,
          'items', (select coalesce(json_agg(json_build_object('id', i.id, 'name', i.name, 'unit', i.unit, 'default_price_paise', i.default_price_paise, 'max_quantity', i.max_quantity, 'active', i.active) order by i.name desc), '[]')
            from public.service_items i where i.service_id = s.id)) order by s.sort_order), '[]') from public.services s)");
    co_return j;
}

const char* kSettings[] = {"commission_bps", "offer_seconds", "search_seconds", "search_radii_m", "cancel_fee_paise", "cancel_grace_seconds"};
Task<Json::Value> settings() {
    auto all = co_await json_row(db(), "select json_object_agg(key, value) from public.platform_settings");
    Json::Value j;
    for (auto k : kSettings) j[k] = all[k];
    co_return j;
}

std::string day(const CtxPtr& c, const char* k) {
    std::string d = c->query(k);
    if (d.size() != 10 || !is_time(d + "T00:00:00Z")) throw ApiError(400, "bad_dates", "Give both dates as YYYY-MM-DD.");
    return d;
}
double whole_number(Fields& f, const char* k, double min, double max) {
    double v = f.number(k, min, max);
    if (std::floor(v) != v) f.fail(k, "must be a whole number");
    return v;
}
}  // namespace

void add_operations_routes() {
    using namespace drogon;

    // Everything that is happening now. Positions are those of drivers who are online and heard from lately.
    add({Get, "/v1/admin/operations", Access::Admin, [](CtxPtr) -> Task<Json::Value> {
        co_return co_await json_row(db(), R"(
            select json_build_object(
              'trips', (select coalesce(json_agg(x), '[]') from (
                select t.id, t.code, t.status, s.need, t.address, t.payment_method, extensions.st_y(t.location::extensions.geometry) as lat, extensions.st_x(t.location::extensions.geometry) as lng,
                  p.name as provider_name, d.id as driver_id, d.display_name as driver_name, t.created_at,
                  extract(epoch from now() - (select max(e.created_at) from public.trip_events e where e.trip_id = t.id))::int as seconds_in_stage,
                  case when d.id is not null then greatest(0, extract(epoch from now() - l.received_at))::int end as silent_seconds
                from public.trips t join public.services s on s.id = t.service_id left join public.providers p on p.id = t.provider_id
                left join public.drivers d on d.id = t.driver_id left join public.driver_locations l on l.driver_id = d.id
                where private.trip_is_open(t.status) order by t.created_at limit 200) x),
              'drivers', (select coalesce(json_agg(x), '[]') from (
                select d.id, d.display_name as name, p.name as provider_name, d.vehicle_kind, d.is_demo, extensions.st_y(l.location::extensions.geometry) as lat, extensions.st_x(l.location::extensions.geometry) as lng,
                  l.heading, greatest(0, extract(epoch from now() - l.received_at))::int as seconds_ago, exists (select 1 from public.trips t where t.driver_id = d.id and private.trip_is_open(t.status)) as busy
                from public.drivers d join public.providers p on p.id = d.provider_id join public.driver_locations l on l.driver_id = d.id
                where d.active and d.online and p.status = 'approved' and p.online and (d.is_demo or l.received_at > now() - interval '30 minutes') order by l.received_at desc limit 300) x),
              'providers_online', (select count(*) from public.providers p where p.status = 'approved' and p.online and private.open_now(p)),
              'waiting', json_build_object('providers', (select count(*) from public.providers where status = 'pending'),
                'reports', (select count(*) from public.trip_reports where status = 'open'))))");
    }});

    // ?q= request code, customer email or provider name. ?status= one state, or "open".
    add({Get, "/v1/admin/trips", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        std::string q = trim(c->query("q")), status = c->query("status"), cursor = c->query("cursor");
        if (!is_utf8(q) || q.size() > 100 || (!status.empty() && status != "open" && !state_from(status)) || (!cursor.empty() && !is_uuid(cursor))) throw ApiError(400, "bad_query", "That search is not valid.");
        auto rows = co_await json_row(db(), R"(
            select coalesce(json_agg(x), '[]') from (
              select t.id, t.code, t.status, s.need, i.name as item, t.quantity, t.total_paise, t.payment_method, t.created_at, t.ended_at, u.email as customer_email, p.name as provider_name, d.display_name as driver_name,
                exists (select 1 from public.trip_reports r where r.trip_id = t.id and r.status = 'open') as reported,
                exists (select 1 from public.trip_events e where e.trip_id = t.id and e.actor_role = 'admin') as ended_by_admin
              from public.trips t join public.services s on s.id = t.service_id join auth.users u on u.id = t.customer_id left join public.service_items i on i.id = t.item_id
              left join public.providers p on p.id = t.provider_id left join public.drivers d on d.id = t.driver_id
              where ($1 = '' or t.code = upper($1) or strpos(lower(coalesce(u.email, '')), lower($1)) > 0 or strpos(lower(coalesce(p.name, '')), lower($1)) > 0)
                and case $2 when '' then true when 'open' then private.trip_is_open(t.status) else t.status::text = $2 end
                and ($3 = '' or (t.created_at, t.id) < (select b.created_at, b.id from public.trips b where b.id = nullif($3, '')::uuid))
              order by t.created_at desc, t.id desc limit 31) x)", q, status, cursor);
        Json::Value j;
        j["next_cursor"] = Json::Value();
        if (rows.size() > 30) {
            j["next_cursor"] = rows[29]["id"];
            rows.resize(30);
        }
        j["trips"] = rows;
        co_return j;
    }});

    // The whole history of one trip. Messages are private, so they are included only when someone reported a problem.
    add({Get, "/v1/admin/trips/{id}/events", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        auto j = co_await json_row(db(), R"(
            select json_build_object('id', t.id, 'code', t.code, 'status', t.status, 'address', t.address, 'destination_name', t.destination_name, 'note', t.note, 'cancel_reason', t.cancel_reason, 'price', t.price,
              'events', (select coalesce(json_agg(json_build_object('from_status', e.from_status, 'to_status', e.to_status, 'actor_role', e.actor_role, 'actor_name', a.full_name, 'detail', e.detail, 'at', e.created_at,
                  'lat', extensions.st_y(e.location::extensions.geometry), 'lng', extensions.st_x(e.location::extensions.geometry)) order by e.id), '[]')
                from public.trip_events e left join public.profiles a on a.id = e.actor_id where e.trip_id = t.id),
              'offers', (select coalesce(json_agg(json_build_object('provider_name', p.name, 'status', o.status, 'total_paise', o.total_paise, 'eta_seconds', o.eta_seconds, 'distance_m', o.distance_m, 'at', o.created_at, 'responded_at', o.responded_at) order by o.created_at), '[]')
                from public.trip_offers o join public.providers p on p.id = o.provider_id where o.trip_id = t.id),
              'reports', (select coalesce(json_agg(json_build_object('role', r.role, 'reason', r.reason, 'body', r.body, 'status', r.status, 'answer', r.answer, 'at', r.created_at) order by r.created_at), '[]') from public.trip_reports r where r.trip_id = t.id),
              'messages', case when exists (select 1 from public.trip_reports r where r.trip_id = t.id) then
                (select coalesce(json_agg(json_build_object('from', case when m.sender_id = t.customer_id then 'customer' when exists (select 1 from public.drivers d where d.user_id = m.sender_id) then 'driver' else 'provider' end, 'body', m.body, 'at', m.created_at) order by m.created_at), '[]')
                  from public.messages m where m.trip_id = t.id) end)
            from public.trips t where t.id = $1::uuid)", c->id);
        if (j.isNull()) not_found();
        co_return j;
    }});

    add({Get, "/v1/admin/reports", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        std::string status = c->query("status");
        if (status != "open" && status != "resolved") throw ApiError(400, "bad_status", "Choose open or resolved.");
        Json::Value j;
        j["reports"] = co_await json_row(db(), R"(
            select coalesce(json_agg(x), '[]') from (
              select r.id, r.trip_id, t.code, r.role, r.reason, r.body, r.status, r.answer, r.created_at, r.resolved_at, o.full_name as person, u.email, p.name as provider_name, t.status as trip_status
              from public.trip_reports r join public.trips t on t.id = r.trip_id join public.profiles o on o.id = r.opened_by join auth.users u on u.id = r.opened_by left join public.providers p on p.id = t.provider_id
              where r.status = $1 order by case when r.status = 'open' then r.created_at end, r.resolved_at desc limit 100) x)", status);
        co_return j;
    }});
    add({Post, "/v1/admin/reports/{id}/answer", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        std::string answer = f.text("answer", 3, 1000);
        f.done();
        co_return co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            auto j = co_await json_row(tx, R"(
                update public.trip_reports set status = 'resolved', answer = $2, resolved_by = $3::uuid, resolved_at = now() where id = $1::uuid and status = 'open'
                returning json_build_object('id', id, 'status', status, 'trip_id', trip_id, 'by', opened_by))", c->id, answer, c->who.id);
            if (j.isNull()) throw ApiError(409, "wrong_state", "This report has already been answered.");
            Json::Value d;
            d["trip_id"] = j["trip_id"];
            co_await audit(tx, c, "report.answered", "trip_report", c->id, d);
            touch(tx, j["trip_id"].asString());
            co_await notify(tx, j["by"].asString(), "report_answered", j["trip_id"].asString(), Json::objectValue);
            j.removeMember("by");
            co_return j;
        });
    }});

    add({Get, "/v1/admin/providers/{id}/documents", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        Json::Value j;
        j["documents"] = co_await json_row(db(), R"(
            select coalesce(json_agg(json_build_object('id', id, 'kind', kind, 'status', status, 'note', note, 'uploaded_at', uploaded_at, 'path', storage_path) order by uploaded_at), '[]')
            from public.provider_documents where provider_id = $1::uuid)", c->id);
        for (auto& d : j["documents"]) {
            d["link"] = co_await signed_link("provider-documents", d["path"].asString());
            d["pdf"] = d["path"].asString().ends_with(".pdf");
            d.removeMember("path");
        }
        co_return j;
    }});
    add({Post, "/v1/admin/documents/{id}/review", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        bool accept = f.choice("decision", {"accept", "reject"}) == "accept";
        std::string note = f.text("note", accept ? 0 : 3, 300);
        f.done();
        co_return co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            auto j = co_await json_row(tx, R"(
                update public.provider_documents set status = case when $2::boolean then 'accepted' else 'rejected' end, note = nullif($3, ''), reviewed_by = $4::uuid, reviewed_at = now()
                where id = $1::uuid returning json_build_object('id', id, 'kind', kind, 'status', status, 'note', note))", c->id, yes(accept), note, c->who.id);
            if (j.isNull()) not_found();
            co_await audit(tx, c, accept ? "document.accepted" : "document.rejected", "provider_document", c->id, j);
            co_return j;
        });
    }});

    // null goes back to the standard commission. Trips already accepted keep the rate they had.
    add({Put, "/v1/admin/providers/{id}/commission", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        std::string bps;
        if (!c->body.isMember("commission_bps")) f.fail("commission_bps", "is required");
        else if (f.has("commission_bps")) bps = std::to_string(std::llround(whole_number(f, "commission_bps", 0, 5000)));
        f.done();
        co_return co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            auto j = co_await json_row(tx, "update public.providers set commission_bps = nullif($2, '')::int where id = $1::uuid returning json_build_object('id', id, 'commission_bps', commission_bps)", c->id, bps);
            if (j.isNull()) not_found();
            co_await audit(tx, c, "provider.commission", "provider", c->id, j);
            co_return j;
        });
    }});

    // Cash goes straight to the provider, so they owe the commission on it.
    add({Get, "/v1/admin/commission", Access::Admin, [](CtxPtr) -> Task<Json::Value> {
        Json::Value j;
        j["owed"] = co_await json_row(db(), R"(
            select coalesce(json_agg(x), '[]') from (
              select v.id, v.name, v.phone, count(*) as jobs, sum(p.commission_paise)::bigint as owed_paise, min(p.created_at) as since
              from public.payments p join public.trips t on t.id = p.trip_id join public.providers v on v.id = t.provider_id
              where p.gateway = 'cash' and p.settled_at is null and p.commission_paise > 0 and not v.is_demo group by v.id order by owed_paise desc limit 100) x)");
        co_return j;
    }});
    add({Post, "/v1/admin/providers/{id}/commission-payment", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        int64_t amount = std::llround(whole_number(f, "amount_paise", 1, 1e12));
        std::string reference = f.text("reference", 3, 200);
        f.done();
        co_return co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            // A job finished since the admin looked would change the sum, so it must match what was on the screen.
            auto r = co_await tx->execSqlCoro(R"(
                with due as (select p.id, p.commission_paise from public.payments p join public.trips t on t.id = p.trip_id
                  where t.provider_id = $1::uuid and p.gateway = 'cash' and p.settled_at is null and p.commission_paise > 0 for update of p),
                paid as (update public.payments p set settled_at = now(), settled_by = $2::uuid, settle_reference = $3 from due where p.id = due.id returning p.commission_paise)
                select coalesce(sum(commission_paise), 0)::bigint, count(*) from paid)", c->id, c->who.id, reference);
            if (r[0][0].as<int64_t>() != amount) throw ApiError(409, "amount_changed", "The amount has changed. Check it and try again.");
            Json::Value d;
            d["amount_paise"] = Json::Int64(amount);
            d["reference"] = reference;
            d["jobs"] = Json::Int64(r[0][1].as<int64_t>());
            co_await audit(tx, c, "commission.received", "provider", c->id, d);
            co_return d;
        });
    }});

    add({Get, "/v1/admin/services", Access::Admin, [](CtxPtr) -> Task<Json::Value> { co_return co_await all_services(); }});
    add({Put, "/v1/admin/services/{id}", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        auto kind = co_await db()->execSqlCoro("select category = 'emergency' from public.services where id = $1", c->id);
        if (kind.empty()) not_found();
        bool emergency = kind[0][0].as<bool>();
        Fields f(c->body);
        Json::Value v, errors(Json::objectValue);
        v["need"] = f.text("need", 2, 40);
        v["name"] = f.text("name", 2, 40);
        v["description"] = f.text("description", 2, 120);
        v["active"] = f.boolean("active");
        v["base_paise"] = v["per_km_paise"] = 0;
        // Emergencies are always free and always shown.
        if (emergency && f.has("active") && !v["active"].asBool()) f.fail("active", "cannot be switched off for an emergency");
        if (!emergency) {
            v["base_paise"] = Json::Int64(std::llround(whole_number(f, "base_paise", 0, 1000000)));
            v["per_km_paise"] = Json::Int64(std::llround(whole_number(f, "per_km_paise", 0, 100000)));
        }
        try { f.done(); } catch (const ApiError& e) { errors = e.fields; }
        v["items"] = Json::arrayValue;
        const Json::Value& items = c->body["items"];
        if (!items.isNull() && (!items.isArray() || items.size() > 20)) errors["items"] = "is not a list";
        else for (auto& row : items) {
            Fields g(row);
            Json::Value x;
            x["id"] = g.text("id", 1, 41);
            x["price"] = Json::Int64(std::llround(whole_number(g, "default_price_paise", 0, 100000)));
            x["most"] = Json::Int64(std::llround(whole_number(g, "max_quantity", 1, 1000)));
            x["active"] = g.boolean("active");
            try { g.done(); } catch (const ApiError& e) { for (auto& k : e.fields.getMemberNames()) errors[x["id"].asString() + "." + k] = e.fields[k]; }
            v["items"].append(x);
        }
        if (!errors.empty()) throw ApiError(422, "invalid_fields", "Please check the highlighted fields.", errors);
        co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            co_await tx->execSqlCoro(R"(
                update public.services s set need = v ->> 'need', name = v ->> 'name', description = v ->> 'description', active = (v ->> 'active')::boolean,
                  base_paise = (v ->> 'base_paise')::bigint, per_km_paise = (v ->> 'per_km_paise')::bigint from (select $2::jsonb as v) b where s.id = $1)", c->id, to_line(v));
            auto r = co_await tx->execSqlCoro(R"(
                update public.service_items i set default_price_paise = x.price, max_quantity = x.most, active = x.active
                from jsonb_to_recordset($2::jsonb) as x(id text, price bigint, most int, active boolean) where i.service_id = $1 and i.id = x.id)", c->id, to_line(v["items"]));
            if (r.affectedRows() != v["items"].size()) throw ApiError(422, "invalid_fields", "One of the options does not belong to this service.");
            // With nothing left to choose, a service sold by quantity would turn into one without a quantity.
            auto left = co_await tx->execSqlCoro("select count(*) > 0 and not bool_or(active) from public.service_items where service_id = $1", c->id);
            if (left[0][0].as<bool>()) throw ApiError(422, "invalid_fields", "Keep at least one option, or switch the whole service off.");
            co_await audit(tx, c, "service.changed", "service", c->id, v);
            co_return Json::Value();
        });
        auto all = co_await all_services();
        for (auto& s : all["services"]) if (s["id"].asString() == c->id) co_return s;
        not_found();
    }, false});

    add({Get, "/v1/admin/settings", Access::Admin, [](CtxPtr) -> Task<Json::Value> { co_return co_await settings(); }});
    add({Put, "/v1/admin/settings", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        Json::Value v;
        auto read = [&](const char* k, double min, double max) { v[k] = Json::Int64(std::llround(whole_number(f, k, min, max))); };
        read("commission_bps", 0, 5000);
        read("offer_seconds", 10, 120);
        read("search_seconds", 60, 1800);
        read("cancel_fee_paise", 0, 100000);
        read("cancel_grace_seconds", 0, 1800);
        const Json::Value& radii = c->body["search_radii_m"];
        bool good = radii.isArray() && !radii.empty() && radii.size() <= 5;
        for (Json::ArrayIndex i = 0; good && i < radii.size(); i++) good = radii[i].isInt() && radii[i].asInt() >= 500 && radii[i].asInt() <= 20000 && (!i || radii[i].asInt() > radii[i - 1].asInt());
        if (good) v["search_radii_m"] = radii;
        else f.fail("search_radii_m", "must be 1 to 5 distances up to 20 km, from near to far");
        f.done();
        co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            co_await tx->execSqlCoro("update public.platform_settings s set value = x.value from jsonb_each($1::jsonb) x where s.key = x.key", to_line(v));
            co_await audit(tx, c, "settings.changed", "settings", "platform", v);
            co_return Json::Value();
        });
        co_return co_await settings();
    }});

    // Days are those of India, and both ends count. A trip belongs to the day it was requested. Trips whose card was
    // never confirmed were never requests to anyone. Demo trips count only while demo mode is on.
    add({Get, "/v1/admin/metrics", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        std::string from = day(c, "from"), to = day(c, "to");
        auto span = co_await db()->execSqlCoro("select $2::date - $1::date", from, to);
        if (span[0][0].as<int>() < 0 || span[0][0].as<int>() > 366) throw ApiError(400, "bad_dates", "Choose a period of up to a year.");
        auto j = co_await json_row(db(), R"(
            with t as (
              select t.*, (t.created_at at time zone 'Asia/Kolkata')::date as day from public.trips t left join public.providers p on p.id = t.provider_id
              where t.created_at >= $1::date::timestamp at time zone 'Asia/Kolkata' and t.created_at < ($2::date + 1)::timestamp at time zone 'Asia/Kolkata'
                and t.cancel_reason is distinct from 'card_not_confirmed' and ($3::boolean or not coalesce(p.is_demo, false))),
            m as (select t.day, p.captured_paise - p.refunded_paise as paid, case when p.purpose = 'tip' then 0 else p.commission_paise - p.commission_refunded_paise end as ours, p.gateway = 'cash' as cash
              from public.payments p join t on t.id = p.trip_id where p.captured_paise > 0),
            o as (select o.status from public.trip_offers o join t on t.id = o.trip_id where o.status in ('accepted', 'declined', 'expired'))
            select json_build_object('requests', count(*), 'open', count(*) filter (where private.trip_is_open(status)), 'completed', count(*) filter (where status = 'completed'),
              'cancelled', count(*) filter (where status in ('cancelled_by_customer', 'cancelled_by_provider')), 'unanswered', count(*) filter (where status = 'no_provider_found'),
              'completion_rate', (count(*) filter (where status = 'completed'))::float8 / nullif(count(*) filter (where not private.trip_is_open(status)), 0),
              'acceptance_rate', (select (count(*) filter (where status = 'accepted'))::float8 / nullif(count(*), 0) from o),
              'average_arrival_seconds', avg(extract(epoch from arrived_at - accepted_at)) filter (where arrived_at is not null)::int,
              'paid_paise', (select coalesce(sum(paid), 0)::bigint from m), 'revenue_paise', (select coalesce(sum(ours), 0)::bigint from m), 'cash_revenue_paise', (select coalesce(sum(ours) filter (where cash), 0)::bigint from m),
              'days', (select json_agg(json_build_object('day', d::date, 'requests', (select count(*) from t where t.day = d::date), 'completed', (select count(*) from t where t.day = d::date and t.status = 'completed'),
                  'revenue_paise', (select coalesce(sum(ours), 0)::bigint from m where m.day = d::date)) order by d) from generate_series($1::date::timestamp, $2::date::timestamp, '1 day') d),
              'services', (select coalesce(json_agg(x order by x.requests desc, x.name), '[]') from (select s.name, count(*) as requests, count(*) filter (where t.status = 'completed') as completed from t join public.services s on s.id = t.service_id group by s.id) x))
            from t)", from, to, yes(config().demo_mode));
        j["includes_demo"] = config().demo_mode;
        co_return j;
    }});
}
}  // namespace api

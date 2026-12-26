#include "api/search.hpp"

#include <trantor/utils/ConcurrentTaskQueue.h>

#include <algorithm>
#include <cmath>
#include <thread>

#include "domain/matching.hpp"

namespace api {
namespace {
Cities& g_cities = *new Cities;

trantor::ConcurrentTaskQueue& workers() {
    static auto* q = new trantor::ConcurrentTaskQueue(std::clamp<size_t>(std::thread::hardware_concurrency(), 1, 4), "routes");
    return *q;
}
struct OnWorker : drogon::CallbackAwaiter<void> {
    explicit OnWorker(std::function<void()> f) : work(std::move(f)) {}
    void await_suspend(std::coroutine_handle<> h) {
        workers().runTaskInQueue([this, h] {
            try { work(); } catch (...) { setException(std::current_exception()); }
            drogon::app().getLoop()->queueInLoop([h] { h.resume(); });
        });
    }
    std::function<void()> work;
};
}  // namespace

void load_cities(const std::string& dir) { g_cities.load(dir); }

const City& city_at(Pt p) {
    const City* c = g_cities.at(p);
    if (!c) throw ApiError(422, "outside_service_area", "We are not in that area yet.");
    return *c;
}
Pt point(Fields& f, const char* lat, const char* lng) {
    double a = f.number(lat, -90, 90), b = f.number(lng, -180, 180);
    return Pt(a, b);
}
Json::Value whole(double v) { return Json::Int64(std::llround(v)); }
Json::Value quote_json(const Quote& q) {
    Json::Value j;
    j["base_paise"] = Json::Int64(q.base_paise);
    j["distance_paise"] = Json::Int64(q.distance_paise);
    j["items_paise"] = Json::Int64(q.items_paise);
    j["discount_paise"] = Json::Int64(q.discount_paise);
    j["total_paise"] = Json::Int64(q.total_paise);
    j["distance_m"] = Json::Int64(q.distance_m);
    return j;
}
Task<> on_worker(std::function<void()> work) { co_await OnWorker(std::move(work)); }

Search read_search(Fields& f) {
    Search s;
    s.at = point(f, "lat", "lng");
    s.service = f.text("service_id", 1, 41);
    if (f.has("item_id")) s.item = f.text("item_id", 1, 41);
    s.has_dest = f.has("dest_lat") || f.has("dest_lng");
    if (s.has_dest) s.dest = point(f, "dest_lat", "dest_lng");
    // Stored to two decimals, so price and stock are worked out from the same number.
    if (f.has("quantity")) s.quantity = std::round(f.number("quantity", 0.5, 1000) * 100) / 100;
    return s;
}

Task<> check_search(Search& s, Fields& f) {
    const City& city = city_at(s.at);
    auto j = co_await json_row(db(), R"(
        select json_build_object('category', s.category, 'needs_pickup', s.needs_pickup, 'transports_to', s.transports_to, 'helpline', s.helpline,
          'items', (select count(*) from public.service_items i where i.service_id = s.id and i.active),
          'max_quantity', (select i.max_quantity from public.service_items i where i.service_id = s.id and i.active and i.id = nullif($2, '')))
        from public.services s where s.id = $1 and s.active)", s.service, s.item);
    if (j.isNull()) not_found();
    if (j["category"].asString() == "emergency")
        throw ApiError(422, "call_helpline", "This is an emergency. Call " + j["helpline"].asString() + " now.");
    s.needs_pickup = j["needs_pickup"].asBool();
    bool priced_by_item = j["items"].asInt() > 0, tow = j["transports_to"].asString() == "garage";
    if (priced_by_item && j["max_quantity"].isNull()) f.fail("item_id", "choose one of the options");
    else if (priced_by_item && (s.quantity <= 0 || s.quantity > j["max_quantity"].asDouble())) f.fail("quantity", "must be between 0.5 and " + std::to_string(j["max_quantity"].asInt()));
    else if (!priced_by_item && (!s.item.empty() || s.quantity > 0)) f.fail("item_id", "does not apply to this service");
    if (tow && !s.has_dest) f.fail("destination", "choose where to tow the vehicle");
    f.done();
    if (!tow) s.has_dest = false;
    if (tow && &city != &city_at(s.dest)) throw ApiError(422, "outside_service_area", "The destination must be in the same city.");
}

Task<std::vector<Found>> find_providers(Search s) {
    const City& city = city_at(s.at);
    // Approved, online, in range, offering this, in stock, with a driver to spare whose position is fresh.
    auto rows = co_await json_row(db(), R"(
        select coalesce(json_agg(x), '[]') from (
          select p.id, p.name, p.kind, p.is_demo, extensions.st_y(p.location::extensions.geometry) as lat, extensions.st_x(p.location::extensions.geometry) as lng,
            p.rating_sum, p.rating_count, p.offers_received, p.offers_accepted,
            coalesce(ps.base_paise, s.base_paise) as base, coalesce(ps.per_km_paise, s.per_km_paise) as per_km,
            coalesce(pi.price_paise, si.default_price_paise, 0) as item_price, d.lat as driver_lat, d.lng as driver_lng
          from (select extensions.st_point($3::float8, $2::float8, 4326)::extensions.geography as at) me
          join public.providers p on p.status = 'approved' and p.online and private.open_now(p) and extensions.st_dwithin(p.location, me.at, 20000)
          join public.services s on s.id = $1
          join public.provider_services ps on ps.provider_id = p.id and ps.service_id = s.id and ps.active
          left join public.service_items si on si.id = nullif($4, '')
          left join public.provider_items pi on pi.provider_id = p.id and pi.item_id = si.id
          cross join lateral (
            select extensions.st_y(l.location::extensions.geometry) as lat, extensions.st_x(l.location::extensions.geometry) as lng
            from private.free_drivers(p.id, s.id) dr join public.driver_locations l on l.driver_id = dr.id
            order by extensions.st_distance(l.location, case when s.needs_pickup then p.location else me.at end) limit 1) d
          where extensions.st_dwithin(p.location, me.at, p.service_radius_m)
            and (extensions.st_dwithin(p.location, me.at, $7::float8) or p.id = nullif($9, '')::uuid)
            and (si.id is null or pi.stock >= $5::numeric) and (not p.is_demo or $6::boolean)
            and private.spare_drivers(p.id, s.id) > 0
            and not exists (select 1 from public.trip_offers o where o.trip_id = nullif($8, '')::uuid and o.provider_id = p.id)
          order by p.id is distinct from nullif($9, '')::uuid, extensions.st_distance(p.location, me.at) limit 8) x)",
        s.service, std::to_string(s.at.lat), std::to_string(s.at.lng), s.item, std::to_string(s.quantity),
        std::string(config().demo_mode ? "true" : "false"), std::to_string(s.radius_m), s.trip, s.preferred);

    std::vector<Found> found(rows.size());
    co_await OnWorker([&] {
        Drive onward;
        if (s.has_dest) onward = city.graph.route(s.at, s.dest);
        for (Json::ArrayIndex i = 0; i < rows.size(); i++) {
            Found& x = found[i];
            x.row = rows[i];
            Pt shop(x.row["lat"].asDouble(), x.row["lng"].asDouble()), driver(x.row["driver_lat"].asDouble(), x.row["driver_lng"].asDouble());
            Drive to_customer = city.graph.route(shop, s.at);
            x.charged_m = to_customer.total_m() + onward.total_m();
            if (s.needs_pickup) {
                x.drive = city.graph.route(driver, shop);
                x.drive.append(to_customer);
            } else {
                x.drive = city.graph.route(driver, s.at);
            }
            x.drive.ok = x.drive.ok && to_customer.ok && (!s.has_dest || onward.ok);
            if (!x.drive.ok) continue;
            x.eta = x.drive.total_s() + (s.needs_pickup ? kCollectSeconds : 0);
            x.score = match_score({x.eta, x.row["rating_sum"].asInt(), x.row["rating_count"].asInt(),
                                   x.row["offers_received"].asInt(), x.row["offers_accepted"].asInt()});
            x.quote = make_quote({x.row["base"].asInt64(), x.row["per_km"].asInt64(), x.row["item_price"].asInt64()},
                                 std::llround(x.charged_m), std::llround(s.quantity * 100));
        }
    });
    std::erase_if(found, [](const Found& x) { return !x.drive.ok; });
    std::stable_sort(found.begin(), found.end(), [](const Found& a, const Found& b) { return a.score < b.score; });
    co_return found;
}
}  // namespace api

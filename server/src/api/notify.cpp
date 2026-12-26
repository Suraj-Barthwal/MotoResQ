#include "api/notify.hpp"

#include <atomic>
#include <chrono>
#include <ctime>
#include <mutex>
#include <unordered_map>

#include "api/payments.hpp"
#include "notify/channels.hpp"
#include "notify/webpush.hpp"

namespace api {
namespace {
using namespace drogon;

const std::optional<push::Keys>& vapid_keys() {
    static const auto k = push::keys_from(config().vapid_private);
    return k;
}
::notify::Mailer* mailer() {
    static const auto m = config().email_key.empty() ? nullptr : ::notify::resend({config().email_key, config().email_from, config().email_api});
    return m.get();
}
std::string why() {
    try { throw; }
    catch (const orm::DrogonDbException& e) { return e.base().what(); }
    catch (const std::exception& e) { return e.what(); }
}
void complain(const char* what, const std::string& error) {
    Json::Value f;
    f["error"] = error;
    log_event("error", what, f);
}

// Whose side of the trip the reader is on, so that a tap opens the right page.
#define kSide "case when exists (select 1 from public.trips t where t.id = trip_id and t.customer_id = user_id) then 'customer' else (select p.role::text from public.profiles p where p.id = user_id) end"

// How long a message is worth delivering, in seconds. A request that has gone to someone else must not ring a phone.
int worth(const std::string& kind) {
    if (kind == "new_request") return 30;
    if (kind == "nearly_there" || kind == "arrived" || kind == "on_the_way") return 600;
    if (kind == "message" || kind == "new_job") return 3600;
    return 86400;
}

HttpClientPtr client_for(const std::string& origin) {
    static std::mutex lock;
    static std::unordered_map<std::string, HttpClientPtr> all;
    std::lock_guard<std::mutex> hold(lock);
    if (all.size() > 64) all.clear();
    auto& c = all[origin];
    if (!c) c = HttpClient::newHttpClient(origin, app().getLoop());
    return c;
}

// 0: could not reach the service.
Task<int> post_push(push::Subscription s, std::string text, int ttl) {
    try {
        auto req = HttpRequest::newHttpRequest();
        req->setMethod(Post);
        const std::string origin = push::origin_of(s.endpoint);
        req->setPathEncode(false);
        req->setPath(s.endpoint.substr(origin.size()));
        req->setContentTypeCode(CT_APPLICATION_OCTET_STREAM);
        req->addHeader("Content-Encoding", "aes128gcm");
        req->addHeader("TTL", std::to_string(ttl));
        req->addHeader("Urgency", "high");
        req->addHeader("Authorization", push::vapid(s.endpoint, *vapid_keys(), config().app_url, std::time(nullptr)));
        req->setBody(push::encrypt(text, s));
        auto res = co_await client_for(origin)->sendRequestCoro(req, 10.0);
        co_return static_cast<int>(res->getStatusCode());
    } catch (const std::exception&) {
        co_return 0;
    }
}

Task<> send_push(Json::Value n) {
    int left = worth(n["kind"].asString()) - n["age"].asInt();
    bool again = false;
    if (left > 0) {
        auto subs = co_await db()->execSqlCoro("select id::text, endpoint, p256dh, auth from public.push_subscriptions where user_id = $1::uuid", n["user_id"].asString());
        Json::Value m;
        for (auto k : {"id", "kind", "trip_id", "data", "side"}) m[k] = n[k];
        const std::string text = to_line(m);
        for (auto s : subs) {
            int code = co_await post_push({s[1].as<std::string>(), s[2].as<std::string>(), s[3].as<std::string>()}, text, left);
            if (code == 404 || code == 410) co_await db()->execSqlCoro("delete from public.push_subscriptions where id = $1::uuid", s[0].as<std::string>());  // the browser took it back
            else if (code == 0 || code == 429 || code >= 500) again = true;
            else if (code >= 300) complain("push message refused", "status " + std::to_string(code) + " from " + push::origin_of(s[1].as<std::string>()));
        }
    }
    // Three tries in all. A device that already got it shows the repeat in place of the first.
    if (!again) co_await db()->execSqlCoro("update public.notifications set push_at = null where id = $1::uuid", n["id"].asString());
    else co_await db()->execSqlCoro("update public.notifications set push_at = case when push_tries < 3 then clock_timestamp() + interval '5 seconds' end where id = $1::uuid", n["id"].asString());
}

std::string safe(const std::string& s) {
    std::string out;
    for (char c : s) {
        if (c == '&') out += "&amp;";
        else if (c == '<') out += "&lt;";
        else if (c == '>') out += "&gt;";
        else if (c == '"') out += "&quot;";
        else if (c == '\'') out += "&#39;";
        else out += c;
    }
    return out;
}
std::string money(const Json::Value& paise) {
    int64_t p = paise.asInt64();
    std::string whole = std::to_string(p / 100), out;
    // Indian grouping: 1,00,000.
    for (size_t i = 0; i < whole.size(); i++) {
        size_t left = whole.size() - i;
        if (i && (left == 3 || (left > 3 && left % 2 == 1))) out += ',';
        out += whole[i];
    }
    std::string cents = std::to_string(p % 100);
    return "\xE2\x82\xB9" + out + (p % 100 ? "." + std::string(2 - cents.size(), '0') + cents : "");
}

::notify::Email receipt_email(const Json::Value& r, const std::string& to, const std::string& trip, const std::string& key) {
    ::notify::Email m;
    m.to = to;
    m.key = key;
    const std::string code = r["code"].asString(), link = config().app_url + "/trip/" + trip + "/receipt";
    std::vector<std::pair<std::string, std::string>> rows{{"Request", code}, {"Service", r["service_name"].asString() + (r["item"].isNull() ? "" : ", " + r["item"].asString())}};
    if (!r["provider_name"].isNull()) rows.push_back({"Helped by", r["provider_name"].asString() + (r["is_demo"].asBool() ? " (demo)" : "")});
    for (auto& p : r["payments"]) {
        std::string method = p["method"].asString();
        rows.push_back({(p["purpose"].asString() == "tip" ? "Tip, " : "Paid, ") + method, money(p["amount_paise"])});
        if (p["refunded_paise"].asInt64() > 0) rows.push_back({"Refunded", money(p["refunded_paise"])});
    }
    const std::string total = money(Json::Value(Json::Int64(r["paid_paise"].asInt64() - r["refunded_paise"].asInt64())));
    m.subject = "Your MotoResQ receipt: " + total;
    m.text = "Thank you for using MotoResQ.\n\n";
    m.html = "<!doctype html><html lang=\"en\"><body style=\"margin:0;padding:24px;background:#f3f3f3;color:#000000;font:16px/1.5 Arial,sans-serif\"><div style=\"max-width:480px;margin:auto;background:#fff;padding:24px;border-radius:12px\">"
             "<p style=\"margin:0 0 4px;font-size:20px;font-weight:bold;color:#000000\">MotoResQ</p><h1 style=\"margin:0 0 16px;font-size:28px\">" + total + "</h1><table role=\"presentation\" style=\"width:100%;border-collapse:collapse\">";
    for (auto& [k, v] : rows) {
        m.text += k + ": " + v + "\n";
        m.html += "<tr><td style=\"padding:8px 0;border-top:1px solid #e2e2e2;color:#545454\">" + safe(k) + "</td><td style=\"padding:8px 0;border-top:1px solid #e2e2e2;text-align:right\">" + safe(v) + "</td></tr>";
    }
    m.text += "Total: " + total + "\n\nFull receipt: " + link + "\n";
    m.html += "</table><p style=\"margin:20px 0 0\"><a href=\"" + safe(link) + "\" style=\"color:#000000;font-weight:bold\">See the full receipt</a></p></div></body></html>";
    return m;
}

Task<> send_email(std::string id, std::string to, std::string trip) {
    auto r = co_await receipt(trip);
    ::notify::Sent s;
    if (r.isNull()) s.error = "there is no receipt";
    else s = co_await mailer()->send(receipt_email(r, to, trip, "receipt:" + trip));
    if (s.ok) {
        co_await db()->execSqlCoro("update public.emails set status = 'sent', sent_at = now(), error = null where id = $1::uuid", id);
        co_return;
    }
    // Twelve tries take about a day, as long as the mail company remembers the key that prevents a second copy.
    co_await db()->execSqlCoro("update public.emails set error = left($2, 500), status = case when $3::boolean and tries < 12 then 'pending' else 'failed' end where id = $1::uuid", id, s.error, std::string(s.again ? "true" : "false"));
    complain(s.again ? "email not sent, will retry" : "email refused", s.error);
}

// Things that follow from the state of a trip rather than from one step. Checked again and again, so a crash cannot skip them.
Task<> follow_up() {
    auto due = co_await db()->execSqlCoro(R"(
        insert into public.notifications (user_id, trip_id, kind, data, push_at)
        select t.customer_id, t.id, 'payment_due', json_build_object('code', t.code, 'amount_paise', private.payment_due(t)), case when $1::boolean then clock_timestamp() end
        from public.trips t where t.ended_at > now() - interval '1 day' and t.payment_method <> 'cash' and private.payment_due(t) > 0
          and not exists (select 1 from public.notifications n where n.trip_id = t.id and n.kind = 'payment_due')
        on conflict do nothing returning user_id::text)", std::string(vapid_keys() ? "true" : "false"));
    for (auto x : due) tell_user(x[0].as<std::string>());
    if (!mailer()) co_return;
    co_await db()->execSqlCoro(R"(
        insert into public.emails (user_id, trip_id, kind) select t.customer_id, t.id, 'receipt' from public.trips t join auth.users u on u.id = t.customer_id
        where t.ended_at > now() - interval '1 day' and u.email_confirmed_at is not null and coalesce(u.email, '') <> ''
          and exists (select 1 from public.payments p where p.trip_id = t.id and p.purpose = 'trip' and p.captured_paise > 0)
          and not exists (select 1 from public.emails e where e.trip_id = t.id and e.kind = 'receipt')
        on conflict do nothing)");
    // Taking a row moves its next try, so a crash or a second server cannot send it at the same moment.
    auto mails = co_await db()->execSqlCoro(R"(
        with mine as (update public.emails set tries = tries + 1, next_try_at = clock_timestamp() + make_interval(secs => 30 * power(2, least(tries, 9)))
          where id in (select id from public.emails where status = 'pending' and next_try_at <= clock_timestamp() order by next_try_at limit 10 for update skip locked) returning id, user_id, trip_id)
        select m.id::text, u.email, m.trip_id::text from mine m join auth.users u on u.id = m.user_id)");
    for (auto x : mails) co_await send_email(x[0].as<std::string>(), x[1].as<std::string>(), x[2].as<std::string>());
}
}  // namespace

Task<> notify(TxPtr tx, std::string user, std::string kind, std::string trip_id, Json::Value data) {
    if (user.empty()) co_return;
    co_await tx->execSqlCoro("insert into public.notifications (user_id, kind, trip_id, data, push_at) values ($1::uuid, $2, nullif($3, '')::uuid, $4::jsonb, case when $5::boolean then clock_timestamp() end)",
                             user, kind, trip_id, to_line(data), std::string(vapid_keys() ? "true" : "false"));
    touch_user(tx, user);
}

Task<> notify_move(TxPtr tx, const Trip& t, State from, Actor who, std::string actor_id, const Json::Value& detail) {
    std::string customer, provider, driver, asked;
    switch (t.status) {
        case State::Offered:
            asked = detail["provider_id"].asString();
            break;
        case State::Searching:  // given up after accepting; a declined offer is nobody's news
            if (from == State::Offered) co_return;
            customer = "searching_again";
            driver = "job_gone";
            break;
        case State::Accepted: customer = "accepted"; break;
        case State::DriverAssigned: driver = "new_job"; break;
        case State::EnRouteToCustomer: customer = "on_the_way"; break;
        case State::Arrived: customer = "arrived"; break;
        case State::Completed:
            customer = "completed";
            provider = "job_done";
            break;
        case State::CancelledByCustomer:
        case State::CancelledByProvider:
            customer = provider = driver = "cancelled";
            break;
        case State::NoProviderFound:
            if (detail["reason"].asString() != "card_not_confirmed") customer = "no_provider";
            break;
        default: co_return;
    }
    if ((customer + provider + driver + asked).empty()) co_return;
    auto told = co_await tx->execSqlCoro(R"(
        insert into public.notifications (user_id, trip_id, kind, data, push_at)
        select r.who, t.id, r.kind, json_strip_nulls(json_build_object('code', t.code, 'need', s.need, 'provider', p.name, 'driver', d.display_name, 'total_paise', t.total_paise, 'by', $6::text)),
          case when $7::boolean then clock_timestamp() end
        from public.trips t join public.services s on s.id = t.service_id left join public.providers p on p.id = t.provider_id left join public.drivers d on d.id = t.driver_id
        left join public.providers a on a.id = nullif($5, '')::uuid
        cross join lateral (values (t.customer_id, $2), (p.owner_id, $3), (d.user_id, $4), (a.owner_id, case when $5 <> '' then 'new_request' else '' end)) r (who, kind)
        where t.id = $1::uuid and r.who is not null and r.kind <> '' and r.who::text <> $8 returning user_id::text)",
        t.id, customer, provider, driver, asked, std::string(name(who)), std::string(vapid_keys() ? "true" : "false"), actor_id);
    for (auto x : told) touch_user(tx, x[0].as<std::string>());
}

Task<> notify_near(std::string trip_id) {
    auto r = co_await db()->execSqlCoro(R"(
        insert into public.notifications (user_id, trip_id, kind, data, push_at)
        select t.customer_id, t.id, 'nearly_there', json_build_object('code', t.code, 'driver', d.display_name, 'driver_id', d.id), case when $2::boolean then clock_timestamp() end
        from public.trips t join public.drivers d on d.id = t.driver_id where t.id = $1::uuid and t.status = 'en_route_to_customer'
          -- Not right after "on the way", which would say the same twice.
          and not exists (select 1 from public.notifications n where n.trip_id = t.id and n.kind = 'on_the_way' and n.created_at > now() - interval '45 seconds')
        on conflict do nothing returning user_id::text)", trip_id, std::string(vapid_keys() ? "true" : "false"));
    for (auto x : r) tell_user(x[0].as<std::string>());
}

Task<> send_pushes() {
    if (!vapid_keys()) co_return;
    try {
        auto due = co_await db()->execSqlCoro(R"(
            update public.notifications set push_tries = push_tries + 1, push_at = clock_timestamp() + interval '30 seconds'
            where id in (select id from public.notifications where push_at <= clock_timestamp() order by push_at limit 40 for update skip locked)
            returning json_build_object('side', )" kSide R"(, 'id', id, 'user_id', user_id, 'kind', kind, 'trip_id', trip_id, 'data', data, 'age', extract(epoch from clock_timestamp() - created_at)::int)::text)");
        for (auto x : due) {
            Json::Value n;
            Json::Reader().parse(x[0].as<std::string>(), n);
            async_run([n]() -> Task<> {
                try { co_await send_push(n); }
                catch (...) { complain("push message failed, will retry", why()); }
            });
        }
    } catch (...) {
        complain("push messages failed, will retry", why());
    }
}

void start_notifications() {
    static std::atomic<bool> running{false};
    static std::atomic<int> rest{0};
    app().getLoop()->runEvery(2.0, [] {
        if (rest > 0) { rest--; return; }
        if (running.exchange(true)) return;
        async_run([]() -> Task<> {
            co_await send_pushes();
            try { co_await follow_up(); }
            catch (...) {
                complain("notification timer failed, will retry", why());
                rest = 5;
            }
            running = false;
        });
    });
    app().getLoop()->runEvery(3600.0, [] {
        async_run([]() -> Task<> {
            try { co_await db()->execSqlCoro("delete from public.notifications where created_at < now() - interval '60 days'"); }
            catch (...) { complain("could not remove old notifications", why()); }
        });
    });
}

void add_notify_routes() {
    add({Get, "/v1/notifications", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        const std::string cursor = c->query("cursor");
        if (cursor.size() > 18 || cursor.find_first_not_of("0123456789") != std::string::npos) throw ApiError(422, "invalid_fields", "That page link is not valid.");
        auto j = co_await json_row(db(), R"(
            with page as (select id, kind, trip_id, data, read_at is not null as read, created_at, (extract(epoch from created_at) * 1000000)::bigint as at, )" kSide R"( as side from public.notifications
              where user_id = $1::uuid and ($2 = '' or created_at < to_timestamp(nullif($2, '')::numeric / 1000000)) order by created_at desc limit 21)
            select json_build_object('notifications', coalesce((select json_agg(json_build_object('id', id, 'side', side, 'kind', kind, 'trip_id', trip_id, 'data', data, 'read', read, 'created_at', created_at) order by created_at desc)
                from (select * from page order by created_at desc limit 20) x), '[]'),
              'unread', (select count(*) from public.notifications where user_id = $1::uuid and read_at is null),
              'next_cursor', case when (select count(*) from page) > 20 then (select min(at)::text from (select at from page order by created_at desc limit 20) y) end))", c->who.id, cursor);
        j["push_key"] = vapid_keys() ? Json::Value(push::to_base64url(vapid_keys()->public_key)) : Json::Value();
        co_return j;
    }});

    // Everything up to the newest one on the screen, so one that arrives meanwhile stays unread.
    add({Post, "/v1/notifications/read", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        std::string upto = f.text("up_to", 36, 36);
        if (!is_uuid(upto)) f.fail("up_to", "is not valid");
        f.done();
        auto r = co_await db()->execSqlCoro("update public.notifications set read_at = now() where user_id = $1::uuid and read_at is null and created_at <= (select created_at from public.notifications where id = $2::uuid and user_id = $1::uuid)", c->who.id, upto);
        tell_user(c->who.id);  // other devices drop their badge
        Json::Value j;
        j["read"] = Json::UInt64(r.affectedRows());
        co_return j;
    }});

    add({Post, "/v1/push-subscriptions", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        if (!vapid_keys()) throw ApiError(422, "push_unavailable", "Notifications to this device are not available yet.");
        Fields f(c->body);
        push::Subscription s{f.text("endpoint", 10, 1000), f.text("p256dh", 80, 100), f.text("auth", 20, 30)};
        if (!push::subscription_ok(s, !config().strict())) f.fail("endpoint", "is not from a browser we can reach");
        f.done();
        // The same browser may be used by someone else later; the last one to sign in gets the messages.
        co_await db()->execSqlCoro("insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values ($1::uuid, $2, $3, $4) "
                                   "on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now()", c->who.id, s.endpoint, s.p256dh, s.auth);
        co_await db()->execSqlCoro("delete from public.push_subscriptions where id in (select id from public.push_subscriptions where user_id = $1::uuid order by created_at desc offset 10)", c->who.id);
        c->status = 201;
        Json::Value j;
        j["ok"] = true;
        co_return j;
    }});

    add({Delete, "/v1/push-subscriptions", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        std::string endpoint = f.text("endpoint", 10, 1000);
        f.done();
        co_await db()->execSqlCoro("delete from public.push_subscriptions where endpoint = $1 and user_id = $2::uuid", endpoint, c->who.id);
        Json::Value j;
        j["ok"] = true;
        co_return j;
    }});
}
}  // namespace api

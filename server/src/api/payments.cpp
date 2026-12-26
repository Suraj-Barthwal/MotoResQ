#include "api/payments.hpp"

#include <atomic>
#include <cmath>
#include <ctime>

#include "domain/pricing.hpp"
#include "payments/gateway.hpp"

namespace api {
namespace {
constexpr int kRefundTries = 24;  // about 13 hours, well before the gateway forgets the key that prevents a second refund

std::string str(const drogon::orm::Field& f) { return f.isNull() ? "" : f.as<std::string>(); }
std::string num(int64_t n) { return std::to_string(n); }
std::string yes(bool b) { return b ? "true" : "false"; }

pay::Gateway* gateway() {
    static const std::unique_ptr<pay::Gateway> g = config().stripe_key.empty() ? nullptr : pay::stripe({config().stripe_key, config().stripe_webhook_secrets, config().stripe_api});
    return g.get();
}
pay::Gateway& need_gateway() {
    if (!gateway()) throw ApiError(422, "card_unavailable", "Card payment is not available yet. Choose cash.");
    return *gateway();
}
void complain(const std::string& what, const std::string& id, const std::string& error) {
    Json::Value f;
    f["id"] = id;
    f["error"] = error;
    log_event("error", what, f);
}
[[noreturn]] void report(const pay::Error& e) {
    if (e.unsure) throw ApiError(503, "payments_down", "The payment service is not answering. Nothing was charged. Try again in a moment.");
    throw ApiError(422, "payment_refused", "The payment service refused this: " + std::string(e.what()));
}
std::string describe_error() {
    try { throw; }
    catch (const drogon::orm::DrogonDbException& e) { return e.base().what(); }
    catch (const std::exception& e) { return e.what(); }
}

// Records what the payment company says about one payment. Safe to repeat and to call in any order.
Task<> apply(pay::Intent i) {
    auto known = co_await db()->execSqlCoro("select trip_id::text, id::text from public.payments where (gateway = $1 and gateway_payment_id = $2) or (gateway = $1 and gateway_payment_id is null and id::text = $3)",
                                            std::string(gateway()->name()), i.id, i.reference);
    if (known.empty()) co_return;  // not one of ours
    std::string trip = known[0][0].as<std::string>(), id = known[0][1].as<std::string>();
    auto out = co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
        Json::Value j;
        Trip t = co_await lock_trip(tx, trip);
        auto r = co_await tx->execSqlCoro("select p.status, p.purpose, p.destination_account is null, p.todo is null, t.commission_bps, t.payment_method = 'card' and t.funded_at is null "
                                          "from public.payments p join public.trips t on t.id = p.trip_id where p.id = $1::uuid for update of p", id);
        std::string was = r[0][0].as<std::string>(), purpose = r[0][1].as<std::string>();
        bool paid = was == "captured" || was == "partially_refunded" || was == "refunded" || was == "disputed", over = was == "released" || was == "expired" || was == "failed";
        // An older answer that arrives late must not undo a newer one.
        if (i.status != pay::Status::Captured && (paid || over)) co_return j;
        co_await tx->execSqlCoro("update public.payments set gateway_payment_id = $2, method_label = coalesce(nullif($3, ''), method_label), charge_id = coalesce(nullif($4, ''), charge_id) where id = $1::uuid",
                                 id, i.id, i.method, i.charge);
        switch (i.status) {
            case pay::Status::Created:
                if (!i.problem.empty())
                    co_await tx->execSqlCoro("update public.payments set status = 'created', failure_code = nullif($2, ''), failure_message = $3 where id = $1::uuid", id, i.problem_code, i.problem);
                break;
            case pay::Status::NeedsAction:
                co_await tx->execSqlCoro("update public.payments set status = 'requires_action' where id = $1::uuid", id);
                break;
            case pay::Status::Authorised:
                co_await tx->execSqlCoro("update public.payments set status = 'authorised', authorised_until = to_timestamp(nullif($2, '0')::float8), failure_code = null, failure_message = null where id = $1::uuid", id, num(i.held_until));
                if (is_open(t.status) && r[0][5].as<bool>()) {
                    co_await tx->execSqlCoro("update public.trips set funded_at = clock_timestamp(), version = version + 1, search_deadline = clock_timestamp() + make_interval(secs => private.setting('search_seconds')::int) where id = $1::uuid", t.id);
                    j["search"] = true;
                }
                // The trip may have ended or changed provider while the customer was at their bank's page.
                if (r[0][3].as<bool>()) co_await settle_payments(tx, t);
                break;
            case pay::Status::Captured: {
                int64_t fee = purpose == "trip" ? commission_paise(i.received, r[0][4].as<int>()) : 0;
                int64_t fee_back = r[0][2].as<bool>() ? (i.received ? fee * i.refunded / i.received : 0) : std::min(fee, i.commission_refunded);
                co_await tx->execSqlCoro(R"(
                    update public.payments set captured_paise = $2::bigint, refunded_paise = $3::bigint, commission_paise = $4::bigint, commission_refunded_paise = $5::bigint,
                      provider_paise = greatest(0, $2::bigint - $3::bigint - ($4::bigint - $5::bigint)), todo = null, failure_code = null, failure_message = null,
                      status = case when dispute_status is not null and dispute_status not in ('won', 'warning_closed') then 'disputed' when $3::bigint = 0 then 'captured'
                        when $3::bigint >= $2::bigint then 'refunded' else 'partially_refunded' end where id = $1::uuid)", id, num(i.received), num(i.refunded), num(fee), num(fee_back));
                if (purpose == "tip") co_await tx->execSqlCoro("update public.trips set tip_paise = $2::bigint where id = $1::uuid", t.id, num(i.received));
                break;
            }
            case pay::Status::Released:
            case pay::Status::Expired:
                co_await tx->execSqlCoro("update public.payments set status = $2, todo = null where id = $1::uuid", id, std::string(i.status == pay::Status::Expired ? "expired" : "released"));
                break;
        }
        touch(tx, t.id);
        co_return j;
    });
    if (out.isNull()) co_return;
    try { co_await dispatch(trip); }
    catch (...) { complain("first offer failed, will retry", trip, describe_error()); }
}

Task<> sync(std::string intent) { co_await apply(co_await gateway()->intent(intent)); }

// Captures or releases one hold. Problems leave it queued for another try.
Task<> carry_out(std::string id) {
    auto r = co_await db()->execSqlCoro("select p.gateway_payment_id, p.todo, p.todo_paise, p.tries, p.destination_account is null, t.commission_bps from public.payments p "
                                        "join public.trips t on t.id = p.trip_id where p.id = $1::uuid and p.todo is not null", id);
    if (r.empty()) co_return;
    std::string intent = str(r[0][0]);
    if (intent.empty()) {  // it never reached the payment company, so there is nothing to undo
        co_await db()->execSqlCoro("update public.payments set status = 'failed', todo = null where id = $1::uuid and gateway_payment_id is null", id);
        co_return;
    }
    bool capture = r[0][1].as<std::string>() == "capture", unsure = false;
    int tries = r[0][3].as<int>();
    std::string error;
    try {
        if (capture) {
            int64_t amount = r[0][2].as<int64_t>();
            // A new key each time: a payment can only be captured once, and an old key would only repeat the old answer.
            co_await apply(co_await gateway()->capture(intent, amount, r[0][4].as<bool>() ? 0 : commission_paise(amount, r[0][5].as<int>()), "capture:" + id + ":" + num(tries)));
        } else {
            co_await apply(co_await gateway()->release(intent));
        }
        co_return;
    } catch (const pay::Error& e) {
        unsure = e.unsure;
        error = e.what();
    }
    if (!unsure) {
        // Refused. Usually it has expired or was already done, and its present state tells which.
        try {
            auto now = co_await gateway()->intent(intent);
            co_await apply(now);
            if (now.status == pay::Status::Created || now.status == pay::Status::NeedsAction)
                co_await db()->execSqlCoro("update public.payments set status = 'failed', todo = null, failure_message = $2 where id = $1::uuid and todo is not null", id, error);
        } catch (const pay::Error& e) {
            error = e.what();
        }
    }
    auto left = co_await db()->execSqlCoro("update public.payments set tries = tries + 1, todo_at = clock_timestamp() + make_interval(secs => least(3600, power(2, least(tries, 12)))) where id = $1::uuid and todo is not null returning 1", id);
    if (!left.empty()) complain(capture ? "capture failed, will retry" : "release failed, will retry", id, error);
}

Task<> note_refund(pay::RefundResult x) {
    auto r = co_await db()->execSqlCoro("update public.refunds set status = $2 where gateway_refund_id = $1 returning 1", x.id, x.status);
    if (r.empty()) {
        auto p = co_await db()->execSqlCoro("select p.id::text, exists (select 1 from public.refunds f where f.payment_id = p.id and f.status = 'pending' and f.gateway_refund_id is null) from public.payments p where p.gateway_payment_id = $1", x.intent);
        if (p.empty()) co_return;
        if (p[0][1].as<bool>()) throw std::runtime_error("one of our refunds is still being sent");  // looked at again shortly
        co_await db()->execSqlCoro("insert into public.refunds (payment_id, gateway_refund_id, amount_paise, reason, status, idempotency_key) values ($1::uuid, $2, $3::bigint, 'Made at the payment company', $4, $5) on conflict do nothing",
                                   p[0][0].as<std::string>(), x.id, num(x.amount), x.status, "gateway:" + x.id);
    }
    if (!x.intent.empty()) co_await sync(x.intent);
}

Task<> send_refund(std::string id) {
    auto r = co_await db()->execSqlCoro("select p.gateway_payment_id, f.amount_paise, p.destination_account is not null, p.commission_paise > 0, f.tries from public.refunds f join public.payments p on p.id = f.payment_id "
                                        "where f.id = $1::uuid and f.status = 'pending' and f.gateway_refund_id is null", id);
    if (r.empty()) co_return;
    std::string error;
    bool give_up = false;
    try {
        auto x = co_await gateway()->refund(r[0][0].as<std::string>(), r[0][1].as<int64_t>(), r[0][2].as<bool>(), r[0][3].as<bool>(), "refund:" + id);
        co_await db()->execSqlCoro("update public.refunds set gateway_refund_id = $2, status = $3, error = null where id = $1::uuid", id, x.id, x.status);
        co_await sync(r[0][0].as<std::string>());
        co_return;
    } catch (const pay::Error& e) {
        error = e.what();
        give_up = !e.unsure || r[0][4].as<int>() >= kRefundTries;
        if (give_up && e.unsure) error = "No clear answer. Check the payment company's dashboard before trying again.";
    }
    co_await db()->execSqlCoro("update public.refunds set tries = tries + 1, error = $2, status = case when $3::boolean then 'failed' else status end, next_try_at = clock_timestamp() + make_interval(secs => least(3600, power(2, least(tries, 12)))) "
                               "where id = $1::uuid and gateway_refund_id is null", id, error, yes(give_up));
    complain(give_up ? "refund failed" : "refund failed, will retry", id, error);
}

Task<> note_account(std::string account) {
    auto a = co_await gateway()->account(account);
    co_await db()->execSqlCoro("update public.providers set payouts_enabled = $2::boolean where payment_account_id = $1 and payouts_enabled <> $2::boolean", a.id, yes(a.ready));
}

// An event only says that something changed. What it is now is asked for, so late and repeated events do no harm.
Task<> handle_event(std::string type, Json::Value e) {
    std::string object = e["object"].asString(), intent = e["intent"].asString(), account = e["account"].asString();
    auto is = [&](const char* prefix) { return type.rfind(prefix, 0) == 0; };
    if (is("payment_intent.")) {
        co_await sync(object);
    } else if (is("refund.")) {
        co_await note_refund(co_await gateway()->refund_state(object));
    } else if (is("charge.dispute.")) {
        auto d = co_await gateway()->dispute(object);
        co_await db()->execSqlCoro("update public.payments set dispute_status = $2 where gateway_payment_id = $1", d.intent, d.status);
        co_await sync(d.intent);
    } else if (is("charge.") && !intent.empty()) {
        co_await sync(intent);
    } else if (is("account.")) {
        if (type == "account.updated") co_await note_account(object);
    } else if (is("payout.") && !account.empty()) {
        auto p = co_await gateway()->payout(object, account);
        co_await db()->execSqlCoro("insert into public.payouts (provider_id, gateway_payout_id, amount_paise, status, arrival_date) select id, $2, $3::bigint, $4, to_timestamp(nullif($5, '0')::float8)::date from public.providers where payment_account_id = $1 "
                                   "on conflict (gateway_payout_id) do update set status = excluded.status, arrival_date = excluded.arrival_date", account, p.id, num(p.amount), p.status, num(p.arrival));
    }
}
Task<> process_event(std::string id) {
    auto r = co_await json_row(db(), "select json_build_object('type', type, 'payload', payload) from public.stripe_events where id = $1 and processed_at is null", id);
    if (r.isNull()) co_return;
    std::string error;
    try { co_await handle_event(r["type"].asString(), r["payload"]); }
    catch (...) { error = describe_error(); }
    if (error.empty()) {
        co_await db()->execSqlCoro("update public.stripe_events set processed_at = now(), error = null where id = $1", id);
    } else {
        co_await db()->execSqlCoro("update public.stripe_events set tries = tries + 1, error = left($2, 500), next_try_at = clock_timestamp() + make_interval(secs => least(3600, power(2, least(tries, 12)))) where id = $1", id, error);
        complain("payment event failed, will retry", id, error);
    }
}

// The customer never confirmed a card. Their payment is checked once more, in case an event went missing.
Task<> give_up_waiting(std::string trip) {
    auto p = co_await db()->execSqlCoro("select gateway_payment_id from public.payments where trip_id = $1::uuid and gateway_payment_id is not null and status in ('created', 'requires_action')", trip);
    for (auto x : p) co_await sync(x[0].as<std::string>());
    co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
        Trip t = co_await lock_trip(tx, trip);
        auto r = co_await tx->execSqlCoro("update public.trips set cancel_reason = 'card_not_confirmed' where id = $1::uuid and status = 'searching' and funded_at is null returning 1", trip);
        if (r.empty()) co_return Json::Value();
        Json::Value d;
        d["reason"] = "card_not_confirmed";
        co_await move(tx, t, State::NoProviderFound, Actor::System, "", d);
        co_return Json::Value();
    });
}

Task<> each(const char* sql, Task<> (*work)(std::string)) {
    auto due = co_await db()->execSqlCoro(sql);
    for (auto r : due) {
        std::string id = r[0].as<std::string>();
        try { co_await work(id); }
        catch (...) { complain("payment work failed, will retry", id, describe_error()); }
    }
}
Task<> tick() {
    co_await each("select id from public.stripe_events where processed_at is null and next_try_at <= clock_timestamp() order by received_at limit 20", process_event);
    co_await each("select id::text from public.payments where todo is not null and todo_at <= clock_timestamp() order by todo_at limit 20", carry_out);
    co_await each("select id::text from public.refunds where status = 'pending' and gateway_refund_id is null and next_try_at <= clock_timestamp() order by next_try_at limit 20", send_refund);
    co_await each("select id::text from public.trips where status = 'searching' and payment_method = 'card' and funded_at is null and created_at < now() - make_interval(secs => private.setting('card_wait_seconds')::int) limit 20", give_up_waiting);
}

Task<std::string> customer_at_gateway(Principal who) {
    auto r = co_await db()->execSqlCoro("select stripe_customer_id, full_name from public.profiles where id = $1::uuid", who.id);
    if (!r[0][0].isNull()) co_return r[0][0].as<std::string>();
    auto id = co_await gateway()->create_customer(who.email, str(r[0][1]), who.id);
    co_await db()->execSqlCoro("update public.profiles set stripe_customer_id = $2 where id = $1::uuid and stripe_customer_id is null", who.id, id);
    co_return id;
}

// Prepares a payment for the customer's browser to confirm. tip: 0 means the trip itself.
Task<Json::Value> start_payment(CtxPtr c, int64_t tip) {
    auto& g = need_gateway();
    if (co_await role_in(c->id, c->who) != "customer") not_found();
    for (int attempt = 0; attempt < 3; attempt++) {
        auto p = co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            Trip t = co_await lock_trip(tx, c->id);
            auto x = co_await json_row(tx, R"(
                select json_build_object('due', private.payment_due(t), 'code', t.code, 'bps', t.commission_bps, 'tip_ok', (private.payment_view(t) ->> 'tip_allowed')::boolean,
                  'destination', coalesce(case when v.payouts_enabled then v.payment_account_id end, ''))
                from public.trips t left join public.providers v on v.id = coalesce(t.provider_id, t.preferred_provider_id) where t.id = $1::uuid)", t.id);
            bool hold = !tip && is_open(t.status) && t.payment_method == "card";
            int64_t amount = tip ? tip : hold ? t.total_paise : x["due"].asInt64();
            std::string purpose = tip ? "tip" : "trip", destination = x["destination"].asString();
            if (tip && !x["tip_ok"].asBool()) throw ApiError(409, "tip_not_possible", "A tip is no longer possible for this trip.");
            auto live = co_await tx->execSqlCoro(R"(
                select id::text, status, coalesce(gateway_payment_id, ''), amount_paise = $3::bigint and capture_later = $4::boolean and coalesce(destination_account, '') = $5, todo is not null,
                  coalesce(destination_account, '') in ('', $5) from public.payments
                where trip_id = $1::uuid and purpose = $2 and status not in ('failed', 'released', 'expired'))", t.id, purpose, num(amount), yes(hold), destination);
            Json::Value j;
            if (!live.empty()) {
                auto l = live[0];
                std::string status = l[1].as<std::string>();
                bool waiting = status == "created" || status == "requires_action";
                if (!waiting && (status != "authorised" || (hold && l[5].as<bool>() && !l[4].as<bool>()))) {
                    j["done"] = true;
                    co_return j;
                }
                if (!waiting || !l[3].as<bool>() || l[4].as<bool>()) {
                    co_await tx->execSqlCoro("update public.payments set todo = 'release', todo_at = clock_timestamp() where id = $1::uuid and todo is null", l[0].as<std::string>());
                    j["stale"] = l[0].as<std::string>();
                    co_return j;
                }
                j["id"] = l[0].as<std::string>();
                j["intent"] = l[2].as<std::string>();
            }
            if (!amount) throw ApiError(409, "nothing_to_pay", "There is nothing to pay for this trip right now.");
            if (j.isNull()) {
                auto r = co_await tx->execSqlCoro(R"(
                    insert into public.payments (trip_id, purpose, gateway, status, amount_paise, capture_later, destination_account, idempotency_key)
                    values ($1::uuid, $2, $3, 'created', $4::bigint, $5::boolean, nullif($6, ''), gen_random_uuid()::text) returning id::text)",
                    t.id, purpose, std::string(gateway()->name()), num(amount), yes(hold), destination);
                j["id"] = r[0][0].as<std::string>();
                j["intent"] = "";
            }
            j["amount"] = Json::Int64(amount);
            j["hold"] = hold;
            j["destination"] = destination;
            j["commission"] = Json::Int64(tip ? 0 : commission_paise(amount, x["bps"].asInt()));
            j["code"] = x["code"];
            co_return j;
        });
        Json::Value out;
        if (p["done"].asBool()) {
            out["done"] = true;
            co_return out;
        }
        if (p.isMember("stale")) {
            co_await carry_out(p["stale"].asString());
            continue;
        }
        std::string id = p["id"].asString(), session;
        pay::Intent i;
        std::optional<pay::Error> trouble;
        try {
            std::string customer = co_await customer_at_gateway(c->who);
            if (p["intent"].asString().empty()) {
                pay::NewIntent n{id, customer, std::string(tip ? "Tip for MotoResQ trip " : "MotoResQ trip ") + p["code"].asString(), p["amount"].asInt64(), p["commission"].asInt64(), p["hold"].asBool(), p["destination"].asString()};
                i = co_await g.create(n, "create:" + id);
            } else {
                i = co_await g.intent(p["intent"].asString());
            }
            session = co_await g.saved_cards(customer);
        } catch (const pay::Error& e) {
            trouble = e;
        }
        if (trouble) {
            complain("could not start a payment", id, trouble->what());
            if (!trouble->unsure) co_await db()->execSqlCoro("update public.payments set status = 'failed', failure_message = $2 where id = $1::uuid and gateway_payment_id is null", id, std::string(trouble->what()));
            report(*trouble);
        }
        auto kept = co_await db()->execSqlCoro("update public.payments set gateway_payment_id = $2 where id = $1::uuid and status not in ('failed', 'released', 'expired') and todo is null returning 1", id, i.id);
        if (kept.empty()) {  // the trip ended meanwhile
            try { co_await g.release(i.id); } catch (const pay::Error&) {}
            continue;
        }
        if (i.status != pay::Status::Created && i.status != pay::Status::NeedsAction) {
            co_await apply(i);
            out["done"] = true;
            co_return out;
        }
        out["done"] = false;
        out["gateway"] = g.name();
        out["client_secret"] = i.client_secret;
        out["saved_cards_secret"] = session;
        out["amount_paise"] = p["amount"];
        out["hold"] = p["hold"];
        co_return out;
    }
    throw ApiError(409, "wrong_state", "This request has just changed. Try again.");
}

const char* kRefundJson = "json_build_object('id', id, 'amount_paise', amount_paise, 'status', status, 'reason', reason, 'error', error, 'created_at', created_at)";
}  // namespace

bool cards_available() { return gateway() != nullptr; }

Task<> settle_payments(TxPtr tx, const Trip& t) {
    if (t.status == State::Accepted || (is_open(t.status) && !t.provider.empty())) {
        // A hold is tied to one provider's account. For another provider the customer confirms again.
        co_await tx->execSqlCoro(R"(
            update public.payments p set todo = 'release', todo_at = clock_timestamp(), tries = 0 from public.providers v
            where p.trip_id = $1::uuid and p.purpose = 'trip' and p.status in ('created', 'requires_action', 'authorised') and p.capture_later and p.todo is null
              and v.id = $2::uuid and p.destination_account is not null and p.destination_account is distinct from v.payment_account_id)", t.id, t.provider);
        co_return;
    }
    if (is_open(t.status)) co_return;
    if (t.payment_method == "cash") {
        if (t.status == State::Completed)
            co_await tx->execSqlCoro(R"(
                insert into public.payments (trip_id, purpose, gateway, status, amount_paise, captured_paise, commission_paise, provider_paise, idempotency_key)
                select id, 'trip', 'cash', 'captured', total_paise, total_paise, total_paise * commission_bps / 10000, total_paise - total_paise * commission_bps / 10000, 'cash:' || id
                from public.trips where id = $1::uuid on conflict do nothing)", t.id);
        co_return;
    }
    // Take what is owed out of the hold and let the rest go.
    co_await tx->execSqlCoro(R"(
        update public.payments p set tries = 0, todo_at = clock_timestamp(), todo_paise = least(x.due, p.amount_paise),
          todo = case when p.status = 'authorised' and x.due > 0 and (p.destination_account is null or p.destination_account = x.account) then 'capture' else 'release' end
        from (select t.id, private.payment_due(t) as due, v.payment_account_id as account from public.trips t left join public.providers v on v.id = t.provider_id where t.id = $1::uuid) x
        where p.trip_id = x.id and p.purpose = 'trip' and p.capture_later and p.todo is null and p.status in ('created', 'requires_action', 'authorised'))", t.id);
}

void start_payments() {
    if (!gateway()) return;
    static std::atomic<bool> running{false};
    static std::atomic<int> rest{0};
    drogon::app().getLoop()->runEvery(1.0, [] {
        if (rest > 0) { rest--; return; }
        if (running.exchange(true)) return;
        drogon::async_run([]() -> Task<> {
            try { co_await tick(); }
            catch (...) {
                complain("payment timer failed, will retry", "", describe_error());
                rest = 5;
            }
            running = false;
        });
    });
}

Task<Json::Value> receipt(std::string trip_id) {
    co_return co_await json_row(db(), R"(
        select json_build_object('code', t.code, 'status', t.status, 'service_name', s.name, 'item', i.name, 'quantity', t.quantity, 'provider_name', p.name, 'provider_address', p.address, 'is_demo', p.is_demo,
          'customer_name', c.full_name, 'requested_at', t.created_at, 'ended_at', t.ended_at, 'price', case when t.status = 'completed' then t.price end, 'cancel_fee_paise', t.cancel_fee_paise,
          'payments', x.list, 'paid_paise', x.paid, 'refunded_paise', x.refunded, 'due_paise', private.payment_due(t))
        from public.trips t join public.services s on s.id = t.service_id join public.profiles c on c.id = t.customer_id left join public.service_items i on i.id = t.item_id left join public.providers p on p.id = t.provider_id
        cross join lateral (select json_agg(json_build_object('purpose', m.purpose, 'method', case when m.gateway = 'cash' then 'cash' else coalesce(m.method_label, 'card') end, 'amount_paise', m.captured_paise,
            'refunded_paise', m.refunded_paise, 'at', m.created_at) order by m.created_at) as list, sum(m.captured_paise) as paid, sum(m.refunded_paise) as refunded
          from public.payments m where m.trip_id = t.id and m.captured_paise > 0) x
        where t.id = $1::uuid and x.list is not null)", trip_id);
}

void add_payment_routes() {
    using namespace drogon;

    add({Post, "/v1/trips/{id}/payment", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> { co_return co_await start_payment(c, 0); }});

    add({Post, "/v1/trips/{id}/tip", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        double tip = f.number("amount_paise", 1000, 500000);
        if (std::fmod(tip, 100) != 0) f.fail("amount_paise", "must be whole rupees");
        f.done();
        co_return co_await start_payment(c, std::llround(tip));
    }});

    // Right after the customer confirms, so the screen need not wait for the payment company's own message.
    add({Post, "/v1/trips/{id}/payment/check", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        need_gateway();
        if (co_await role_in(c->id, c->who) != "customer") not_found();
        auto r = co_await db()->execSqlCoro("select gateway_payment_id from public.payments where trip_id = $1::uuid and gateway_payment_id is not null and status in ('created', 'requires_action')", c->id);
        try { for (auto x : r) co_await sync(x[0].as<std::string>()); }
        catch (const pay::Error& e) { report(e); }
        co_return co_await trip_view(c->id, "customer");
    }});

    add({Get, "/v1/trips/{id}/receipt", Access::SignedIn, [](CtxPtr c) -> Task<Json::Value> {
        if (co_await role_in(c->id, c->who) != "customer") not_found();
        auto j = co_await receipt(c->id);
        if (j.isNull()) throw ApiError(409, "no_receipt", "There is no receipt yet, because nothing has been paid.");
        co_return j;
    }});

    // The payment company calls this. The signature is the only thing that makes it trustworthy.
    add({Post, "/v1/webhooks/{id}", Access::Signed, [](CtxPtr c) -> Task<Json::Value> {
        if (!gateway() || c->id != gateway()->name()) not_found();
        auto e = gateway()->event(std::string(c->req->getBody()), c->req->getHeader("stripe-signature"), std::time(nullptr));
        if (!e) throw ApiError(400, "bad_signature", "The signature is missing, wrong or too old.");
        Json::Value j;
        j["received"] = true;
        if (e->live != gateway()->live()) co_return j;  // a test event sent to the live address, or the reverse
        Json::Value kept;  // only what is needed to look it up; the event itself holds personal details
        kept["object"] = e->object;
        kept["intent"] = e->intent;
        kept["account"] = e->account;
        auto r = co_await db()->execSqlCoro("insert into public.stripe_events (id, type, payload, next_try_at) values ($1, $2, $3::jsonb, clock_timestamp()) on conflict do nothing", e->id, e->type, to_line(kept));
        j["duplicate"] = !r.affectedRows();
        co_return j;  // the timer handles it within a second
    }, false});

    add({Get, "/v1/provider/payout-account", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        Json::Value j;
        j["available"] = cards_available();
        auto r = co_await db()->execSqlCoro("select payment_account_id from public.providers where id = $1::uuid", c->who.provider_id);
        std::string id = str(r[0][0]);
        j["started"] = !id.empty();
        j["ready"] = j["submitted"] = false;
        if (id.empty() || !gateway()) co_return j;
        try {
            auto a = co_await gateway()->account(id);
            j["ready"] = a.ready;
            j["submitted"] = a.submitted;
            co_await db()->execSqlCoro("update public.providers set payouts_enabled = $2::boolean where id = $1::uuid and payouts_enabled <> $2::boolean", c->who.provider_id, yes(a.ready));
        } catch (const pay::Error& e) { report(e); }
        co_return j;
    }});

    // A one-time link to the payment company's own pages: to finish signing up, or to see the account.
    add({Post, "/v1/provider/payout-account", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        auto& g = need_gateway();
        Json::Value j;
        auto r = co_await db()->execSqlCoro("select payment_account_id, name from public.providers where id = $1::uuid", c->who.provider_id);
        std::string id = str(r[0][0]), back = config().app_url + "/provider?tab=earnings";
        try {
            if (id.empty()) {
                id = co_await g.create_account(c->who.email, r[0][1].as<std::string>(), c->who.provider_id);
                co_await db()->execSqlCoro("update public.providers set payment_account_id = $2 where id = $1::uuid and payment_account_id is null", c->who.provider_id, id);
            }
            auto a = co_await g.account(id);
            j["url"] = a.submitted ? co_await g.dashboard_link(id) : co_await g.onboarding_link(id, back, back);
        } catch (const pay::Error& e) { report(e); }
        co_return j;
    }});

    add({Get, "/v1/provider/earnings", Access::Provider, [](CtxPtr c) -> Task<Json::Value> {
        co_return co_await json_row(db(), R"(
            with m as (select p.*, t.code from public.payments p join public.trips t on t.id = p.trip_id where t.provider_id = $1::uuid and p.captured_paise > 0)
            select json_build_object(
              'to_bank_paise', coalesce(sum(provider_paise) filter (where destination_account is not null), 0),
              'held_paise', coalesce(sum(provider_paise) filter (where gateway <> 'cash' and destination_account is null and settled_at is null), 0),
              'settled_paise', coalesce(sum(provider_paise) filter (where gateway <> 'cash' and settled_at is not null), 0),
              'cash_paise', coalesce(sum(captured_paise) filter (where gateway = 'cash'), 0),
              'cash_commission_paise', coalesce(sum(commission_paise) filter (where gateway = 'cash' and settled_at is null), 0),
              'payments', (select coalesce(json_agg(x), '[]') from (select code, purpose, gateway = 'cash' as cash, captured_paise, refunded_paise, commission_paise - commission_refunded_paise as commission_paise, provider_paise, status, created_at
                from m order by created_at desc limit 30) x),
              'payouts', (select coalesce(json_agg(x), '[]') from (select amount_paise, status, arrival_date from public.payouts where provider_id = $1::uuid order by created_at desc limit 20) x)) from m)", c->who.provider_id);
    }});

    add({Get, "/v1/admin/payments", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        std::string q = trim(c->query("q")), show = c->query("show");
        if (!is_utf8(q) || q.size() > 40) throw ApiError(400, "bad_query", "That search is not valid.");
        if (show != "all" && show != "attention" && show != "owed") throw ApiError(400, "bad_query", "Choose all, attention or owed.");
        Json::Value j;
        j["payments"] = co_await json_row(db(), std::string(R"(
            select coalesce(json_agg(x), '[]') from (
              select p.id, p.trip_id, t.code, p.purpose, p.gateway, p.status, p.method_label as method, p.amount_paise, p.captured_paise, p.refunded_paise, p.commission_paise - p.commission_refunded_paise as commission_paise,
                p.provider_paise, p.destination_account is not null as split, p.dispute_status, p.failure_message, p.todo, p.tries, p.settled_at, p.settle_reference, p.created_at,
                v.name as provider_name, u.email as customer_email, (select coalesce(json_agg()") + kRefundJson + R"( order by created_at), '[]') from public.refunds f where f.payment_id = p.id) as refunds
              from public.payments p join public.trips t on t.id = p.trip_id join auth.users u on u.id = t.customer_id left join public.providers v on v.id = t.provider_id
              where ($1 = '' or t.code = upper($1)) and case $2
                when 'attention' then (p.status = 'disputed' or p.tries >= 3 or exists (select 1 from public.refunds f where f.payment_id = p.id and f.status = 'failed'))
                when 'owed' then p.gateway <> 'cash' and p.captured_paise > 0 and p.destination_account is null and p.provider_paise > 0 and p.settled_at is null and not coalesce(v.is_demo, true)
                else true end
              order by p.created_at desc limit 50) x)", q, show);
        co_return j;
    }});

    add({Post, "/v1/admin/payments/{id}/refunds", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        need_gateway();
        std::string key = c->req->getHeader("idempotency-key");
        if (key.size() < 8 || key.size() > 80 || !is_utf8(key)) throw ApiError(422, "idempotency_key_needed", "Send an Idempotency-Key of 8 to 80 characters.");
        Fields f(c->body);
        double wanted = f.number("amount_paise", 1, 1e10);
        if (std::floor(wanted) != wanted) f.fail("amount_paise", "must be whole paise");
        std::string reason = f.text("reason", 3, 300);
        f.done();
        int64_t amount = std::llround(wanted);
        auto out = co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            Json::Value j;
            auto p = co_await tx->execSqlCoro("select trip_id::text, gateway, status, captured_paise, refunded_paise from public.payments where id = $1::uuid for update", c->id);
            if (p.empty()) not_found();
            auto old = co_await tx->execSqlCoro("select id::text, payment_id::text, amount_paise from public.refunds where idempotency_key = $1", "admin:" + key);
            if (!old.empty()) {
                if (old[0][1].as<std::string>() != c->id || old[0][2].as<int64_t>() != amount) throw ApiError(409, "key_reused", "This Idempotency-Key was used for a different refund.");
                j["id"] = old[0][0].as<std::string>();
                co_return j;
            }
            if (p[0][1].as<std::string>() == "cash") throw ApiError(409, "cash_payment", "This was paid in cash, so the provider has to give it back.");
            if (p[0][2].as<std::string>() == "disputed") throw ApiError(409, "disputed", "This payment is disputed. Answer the dispute at the payment company instead.");
            // The refunded total lags behind the refunds: it changes only once the payment company has been asked again.
            // So take whichever is more: the total plus what is unsent, or every refund that has not failed.
            auto w = co_await tx->execSqlCoro("select coalesce(sum(amount_paise) filter (where status = 'pending' and gateway_refund_id is null), 0)::bigint, coalesce(sum(amount_paise) filter (where status in ('pending', 'succeeded')), 0)::bigint "
                                              "from public.refunds where payment_id = $1::uuid", c->id);
            int64_t left = p[0][3].as<int64_t>() - std::max(p[0][4].as<int64_t>() + w[0][0].as<int64_t>(), w[0][1].as<int64_t>());
            if (amount > left) {
                Json::Value e;
                e["amount_paise"] = "is more than what is left";
                throw ApiError(422, "too_much", "Only " + num(left / 100) + " rupees of this payment can still be refunded.", e);
            }
            auto r = co_await tx->execSqlCoro("insert into public.refunds (payment_id, amount_paise, reason, requested_by, idempotency_key, next_try_at) values ($1::uuid, $2::bigint, $3, $4::uuid, $5, clock_timestamp() + interval '40 seconds') returning id::text",
                                              c->id, num(amount), reason, c->who.id, "admin:" + key);
            j["id"] = r[0][0].as<std::string>();
            Json::Value d;
            d["amount_paise"] = Json::Int64(amount);
            d["reason"] = reason;
            d["trip_id"] = p[0][0].as<std::string>();
            co_await audit(tx, c, "payment.refunded", "payment", c->id, d);
            c->status = 201;
            co_return j;
        });
        co_await send_refund(out["id"].asString());
        co_return co_await json_row(db(), std::string("select ") + kRefundJson + " from public.refunds where id = $1::uuid", out["id"].asString());
    }});

    // The provider had no account at the payment company, so their share was paid some other way, such as a bank transfer.
    add({Post, "/v1/admin/payments/{id}/settlement", Access::Admin, [](CtxPtr c) -> Task<Json::Value> {
        Fields f(c->body);
        std::string reference = f.text("reference", 3, 200);
        f.done();
        co_return co_await in_transaction([=](TxPtr tx) -> Task<Json::Value> {
            auto j = co_await json_row(tx, R"(
                update public.payments set settled_at = now(), settled_by = $2::uuid, settle_reference = $3
                where id = $1::uuid and gateway <> 'cash' and destination_account is null and captured_paise > 0 and provider_paise > 0 and settled_at is null and status <> 'disputed'
                returning json_build_object('id', id, 'settled_at', settled_at, 'provider_paise', provider_paise))", c->id, c->who.id, reference);
            if (j.isNull()) throw ApiError(409, "wrong_state", "Nothing is owed to the provider for this payment.");
            Json::Value d;
            d["reference"] = reference;
            d["provider_paise"] = j["provider_paise"];
            co_await audit(tx, c, "payment.settled", "payment", c->id, d);
            co_return j;
        });
    }});
}
}  // namespace api

// Stripe over its REST API; there is no official C++ library. Money moves as destination charges: the platform charges the
// customer, and Stripe passes the provider's part on. Stripe India supports no other split (separate transfers are refused).
#include <cctype>
#include <cstdlib>
#include <map>

#include "crypto.hpp"
#include "payments/gateway.hpp"

namespace pay {
namespace {
using namespace drogon;
constexpr const char* kVersion = "2026-12-16.endive";
constexpr int64_t kTolerance = 300;
using Form = std::vector<std::pair<std::string, std::string>>;

std::string text(const Json::Value& v) { return v.isString() ? v.asString() : ""; }
// A reference is an id, or the whole object when it was expanded.
std::string id_of(const Json::Value& v) { return v.isObject() ? text(v["id"]) : text(v); }
int64_t whole(const Json::Value& v) { return v.isIntegral() ? v.asInt64() : 0; }

Intent read_intent(const Json::Value& j) {
    Intent i;
    i.id = text(j["id"]);
    i.reference = text(j["metadata"]["payment_id"]);
    i.client_secret = text(j["client_secret"]);
    i.amount = whole(j["amount"]);
    std::string s = text(j["status"]), why = text(j["cancellation_reason"]);
    i.status = s == "succeeded" ? Status::Captured : s == "requires_capture" ? Status::Authorised : s == "requires_action" ? Status::NeedsAction
        : s == "canceled" ? (why == "automatic" || why == "expired" ? Status::Expired : Status::Released) : Status::Created;
    if (i.status == Status::Captured) i.received = whole(j["amount_received"]);
    if (const auto& e = j["last_payment_error"]; e.isObject() && i.status == Status::Created) {
        i.problem = text(e["message"]).substr(0, 300);
        i.problem_code = text(e["decline_code"]).empty() ? text(e["code"]) : text(e["decline_code"]);
    }
    if (const auto& c = j["latest_charge"]; c.isObject()) {
        i.charge = text(c["id"]);
        i.refunded = whole(c["amount_refunded"]);
        if (c["application_fee"].isObject()) i.commission_refunded = whole(c["application_fee"]["amount_refunded"]);
        const auto& d = c["payment_method_details"];
        if (d["card"].isObject()) {
            std::string brand = text(d["card"]["brand"]);
            if (!brand.empty()) brand[0] = static_cast<char>(std::toupper(static_cast<unsigned char>(brand[0])));
            i.method = brand + " " + text(d["card"]["last4"]);
            i.held_until = whole(d["card"]["capture_before"]);
        } else if (d.isObject()) {
            i.method = text(d["type"]) == "upi" ? "UPI" : text(d["type"]);
        }
    }
    return i;
}
RefundResult read_refund(const Json::Value& j) {
    std::string s = text(j["status"]);
    return {text(j["id"]), s == "succeeded" ? "succeeded" : s == "failed" || s == "canceled" ? "failed" : "pending", id_of(j["payment_intent"]), whole(j["amount"])};
}

class Stripe final : public Gateway {
public:
    explicit Stripe(StripeSettings s) : s_(std::move(s)) {
        for (int i = 0; i < 2; i++) clients_.push_back(HttpClient::newHttpClient(s_.api_base, app().getLoop()));
    }
    const char* name() const override { return "stripe"; }
    bool live() const override { return s_.secret_key.find("_live_") != std::string::npos; }

    Task<Intent> create(NewIntent n, std::string key) override {
        Form f{{"amount", std::to_string(n.amount)}, {"currency", "inr"}, {"customer", n.customer}, {"description", n.description}, {"automatic_payment_methods[enabled]", "true"},
               {"metadata[payment_id]", n.reference}, {"expand[]", kExpand}};
        // With a hold, Stripe offers only methods that can wait, in practice cards. Without one it also offers the rest, such as UPI.
        if (n.hold) f.push_back({"capture_method", "manual"});
        if (!n.destination.empty()) {
            f.push_back({"transfer_data[destination]", n.destination});
            if (!n.hold && n.commission > 0) f.push_back({"application_fee_amount", std::to_string(n.commission)});
        }
        co_return read_intent(co_await call(Post, "/v1/payment_intents", std::move(f), std::move(key)));
    }
    Task<Intent> intent(std::string id) override { co_return read_intent(co_await call(Get, "/v1/payment_intents/" + id, {{"expand[]", kExpand}})); }
    Task<Intent> capture(std::string id, int64_t amount, int64_t commission, std::string key) override {
        Form f{{"amount_to_capture", std::to_string(amount)}, {"expand[]", kExpand}};
        if (commission > 0) f.push_back({"application_fee_amount", std::to_string(commission)});
        co_return read_intent(co_await call(Post, "/v1/payment_intents/" + id + "/capture", std::move(f), std::move(key)));
    }
    Task<Intent> release(std::string id) override { co_return read_intent(co_await call(Post, "/v1/payment_intents/" + id + "/cancel", {{"expand[]", kExpand}}, "release:" + id)); }

    Task<RefundResult> refund(std::string intent, int64_t amount, bool split, bool commission, std::string key) override {
        Form f{{"payment_intent", intent}, {"amount", std::to_string(amount)}};
        if (split) f.push_back({"reverse_transfer", "true"});
        if (split && commission) f.push_back({"refund_application_fee", "true"});
        co_return read_refund(co_await call(Post, "/v1/refunds", std::move(f), std::move(key)));
    }
    Task<RefundResult> refund_state(std::string id) override { co_return read_refund(co_await call(Get, "/v1/refunds/" + id)); }
    Task<Dispute> dispute(std::string id) override {
        auto j = co_await call(Get, "/v1/disputes/" + id);
        co_return Dispute{id_of(j["payment_intent"]), text(j["status"])};
    }

    Task<std::string> create_customer(std::string email, std::string name, std::string user_id) override {
        Form f{{"metadata[user_id]", user_id}};
        if (!email.empty()) f.push_back({"email", email});
        if (!name.empty()) f.push_back({"name", name});
        co_return text((co_await call(Post, "/v1/customers", std::move(f), "customer:" + user_id))["id"]);
    }
    Task<std::string> saved_cards(std::string customer) override {
        const std::string p = "components[payment_element]", x = p + "[features]";
        // "on_session": only for payments the customer makes themselves. We never charge a saved card on our own.
        Form f{{"customer", customer}, {p + "[enabled]", "true"}, {x + "[payment_method_redisplay]", "enabled"}, {x + "[payment_method_save]", "enabled"},
               {x + "[payment_method_save_usage]", "on_session"}, {x + "[payment_method_remove]", "enabled"}};
        co_return text((co_await call(Post, "/v1/customer_sessions", std::move(f), random_token(16)))["client_secret"]);
    }

    Task<std::string> create_account(std::string email, std::string business, std::string provider_id) override {
        Form f{{"controller[fees][payer]", "application"}, {"controller[losses][payments]", "application"}, {"controller[stripe_dashboard][type]", "express"},
               {"capabilities[card_payments][requested]", "true"}, {"capabilities[transfers][requested]", "true"},
               {"business_profile[name]", business}, {"email", email}, {"metadata[provider_id]", provider_id}};
        co_return text((co_await call(Post, "/v1/accounts", std::move(f), "account:" + provider_id))["id"]);
    }
    Task<Account> account(std::string id) override {
        auto j = co_await call(Get, "/v1/accounts/" + id);
        co_return Account{text(j["id"]), text(j["capabilities"]["transfers"]) == "active" && j["payouts_enabled"].isBool() && j["payouts_enabled"].asBool(),
                          j["details_submitted"].isBool() && j["details_submitted"].asBool()};
    }
    Task<std::string> onboarding_link(std::string account, std::string back, std::string again) override {
        Form f{{"account", account}, {"type", "account_onboarding"}, {"return_url", back}, {"refresh_url", again}};
        co_return text((co_await call(Post, "/v1/account_links", std::move(f), random_token(16)))["url"]);
    }
    Task<std::string> dashboard_link(std::string account) override {
        co_return text((co_await call(Post, "/v1/accounts/" + account + "/login_links", {}, random_token(16)))["url"]);
    }
    Task<Payout> payout(std::string id, std::string account) override {
        auto j = co_await call(Get, "/v1/payouts/" + id, {}, "", account);
        std::string s = text(j["status"]);
        co_return Payout{text(j["id"]), s == "canceled" ? "cancelled" : s, whole(j["amount"]), whole(j["arrival_date"])};
    }

    std::optional<Event> event(const std::string& body, const std::string& signature, int64_t now) const override {
        if (s_.webhook_secrets.empty() || !signature_ok(body, signature, s_.webhook_secrets, now)) return std::nullopt;
        Json::Value j;
        Json::CharReaderBuilder b;
        std::unique_ptr<Json::CharReader> r(b.newCharReader());
        if (!r->parse(body.data(), body.data() + body.size(), &j, nullptr) || !j.isObject()) return std::nullopt;
        const auto& o = j["data"]["object"];
        Event e{text(j["id"]), text(j["type"]), text(o["id"]), id_of(o["payment_intent"]), text(j["account"]), j["livemode"].isBool() && j["livemode"].asBool()};
        if (e.id.empty() || e.type.empty()) return std::nullopt;
        return e;
    }

private:
    static constexpr const char* kExpand = "latest_charge.application_fee";

    Task<Json::Value> call(HttpMethod method, std::string path, Form form = {}, std::string key = "", std::string on_account = "") {
        for (int attempt = 0;; attempt++) {
            auto req = HttpRequest::newHttpRequest();
            req->setMethod(method);
            req->setPath(path);
            req->addHeader("Authorization", "Bearer " + s_.secret_key);
            req->addHeader("Stripe-Version", kVersion);
            if (!key.empty()) req->addHeader("Idempotency-Key", key);
            if (!on_account.empty()) req->addHeader("Stripe-Account", on_account);
            if (method == Get) {
                for (auto& [k, v] : form) req->setParameter(k, v);
            } else {
                std::string body;
                for (auto& [k, v] : form) body += (body.empty() ? "" : "&") + utils::urlEncodeComponent(k) + "=" + utils::urlEncodeComponent(v);
                req->setContentTypeCode(CT_APPLICATION_X_FORM);
                req->setBody(std::move(body));
            }
            HttpResponsePtr res;
            std::string down;
            try {
                res = co_await clients_[turn_++ % clients_.size()]->sendRequestCoro(req, 20.0);
            } catch (const std::exception& e) {
                down = e.what();
            }
            if (!res) {
                // An idle connection may have been closed at the other end. Safe to repeat: changes carry a key.
                if (attempt == 0) continue;
                throw Error(true, "unreachable", "The payment service cannot be reached: " + down);
            }
            const int status = static_cast<int>(res->getStatusCode());
            auto j = res->getJsonObject();
            if (status >= 200 && status < 300 && j) co_return *j;
            std::string code, message;
            if (j && (*j)["error"].isObject()) {
                code = text((*j)["error"]["code"]);
                message = text((*j)["error"]["message"]);
            }
            if (code.empty()) code = "http_" + std::to_string(status);
            // 409: the same key is still being worked on. 401 and 403: our own settings, which a person will fix.
            bool unsure = status >= 500 || status < 300 || status == 429 || status == 409 || status == 401 || status == 403;
            throw Error(unsure, code, message.empty() ? "The payment service answered " + std::to_string(status) : message.substr(0, 300));
        }
    }

    StripeSettings s_;
    std::vector<HttpClientPtr> clients_;
    std::atomic<size_t> turn_{0};
};
}  // namespace

std::unique_ptr<Gateway> stripe(const StripeSettings& s) { return std::make_unique<Stripe>(s); }

bool signature_ok(const std::string& body, const std::string& header, const std::string& secrets, int64_t now) {
    std::string stamp;
    std::vector<std::string> given;
    auto split = [](const std::string& s, auto take) {
        for (size_t at = 0; at <= s.size();) {
            size_t comma = std::min(s.find(',', at), s.size());
            take(s.substr(at, comma - at));
            at = comma + 1;
        }
    };
    split(header, [&](const std::string& part) {
        if (part.rfind("t=", 0) == 0) stamp = part.substr(2);
        if (part.rfind("v1=", 0) == 0) given.push_back(part.substr(3));
    });
    if (stamp.empty() || stamp.size() > 12 || stamp.find_first_not_of("0123456789") != std::string::npos) return false;
    if (std::llabs(now - std::stoll(stamp)) > kTolerance) return false;  // an old, recorded delivery
    bool ok = false;
    split(secrets, [&](const std::string& secret) {
        if (secret.empty()) return;
        std::string right = hmac_sha256_hex(secret, stamp + "." + body);
        for (auto& g : given) ok |= same_text(g, right);
    });
    return ok;
}
}  // namespace pay

#include <doctest/doctest.h>

#include "config.hpp"
#include "crypto.hpp"
#include "payments/gateway.hpp"

TEST_CASE("webhook signatures") {
    const std::string body = R"({"id":"evt_1"})", secret = "whsec_test";
    auto sign = [&](const std::string& s, int64_t t) { return hmac_sha256_hex(s, std::to_string(t) + "." + body); };
    const int64_t now = 1798700000;
    const std::string good = "t=1798700000,v1=" + sign(secret, now);
    CHECK(hmac_sha256_hex("key", "The quick brown fox jumps over the lazy dog") == "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8");
    CHECK(pay::signature_ok(body, good, secret, now));
    CHECK(pay::signature_ok(body, "v0=abc,x=1,v1=0000,v1=" + sign(secret, now) + ",t=1798700000", "whsec_other," + secret, now + 299));
    CHECK_FALSE(pay::signature_ok(body, good, secret, now + 301));
    CHECK_FALSE(pay::signature_ok(body + " ", good, secret, now));
    CHECK_FALSE(pay::signature_ok(body, good, "whsec_other", now));
    CHECK_FALSE(pay::signature_ok(body, good, "", now));
    CHECK_FALSE(pay::signature_ok(body, "t=1798700000,v0=" + sign(secret, now), secret, now));
    for (auto bad : {"", "t=,v1=", "t=99999999999999999999,v1=a", "t=-5,v1=a", ",,,", "v1=a"}) CHECK_FALSE(pay::signature_ok(body, bad, secret, now));
}

TEST_CASE("payment settings that are unsafe in production are refused") {
    auto with = [](const char* key, const char* hook, const char* base) {
        return [=](const char* name) -> std::string {
            const std::string n = name;
            if (n == "APP_ENV") return "production";
            if (n == "DATABASE_URL") return "postgresql://h/db?sslmode=require";
            if (n == "SUPABASE_URL" || n == "APP_URL" || n == "ALLOWED_ORIGINS") return "https://example.test";
            if (n == "SUPABASE_SECRET_KEY") return "s";
            if (n == "STRIPE_SECRET_KEY") return key;
            if (n == "STRIPE_WEBHOOK_SECRET") return hook;
            if (n == "STRIPE_API_BASE") return base;
            return "";
        };
    };
    CHECK_NOTHROW(Config::load(with("", "", "")));
    CHECK_NOTHROW(Config::load(with("sk_live_x", "whsec_x", "")));
    CHECK_THROWS(Config::load(with("sk_live_x", "", "")));
    CHECK_THROWS(Config::load(with("pk_live_x", "whsec_x", "")));
    CHECK_THROWS(Config::load(with("sk_test_x", "whsec_x", "http://127.0.0.1:12111")));
}

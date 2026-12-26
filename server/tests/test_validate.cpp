#include <doctest/doctest.h>

#include <map>

#include "api/rate_limit.hpp"
#include "config.hpp"
#include "crypto.hpp"
#include "validate.hpp"

TEST_CASE("identifiers and contact details") {
    CHECK(is_uuid("d0000000-0000-4000-8000-000000000001"));
    CHECK_FALSE(is_uuid("d0000000-0000-4000-8000-00000000000g"));
    CHECK_FALSE(is_uuid("' or 1=1 --"));
    CHECK(is_phone("+919876543210"));
    CHECK_FALSE(is_phone("9876543210"));
    CHECK(is_email("a.b@example.co.in"));
    for (auto bad : {"a@b", "@example.com", "a b@example.com", "a@@example.com", "a@example.c", "a@example."}) CHECK_FALSE(is_email(bad));
    CHECK(is_utf8("देहरादून"));
    CHECK_FALSE(is_utf8("\xC0\xAF"));
    CHECK_FALSE(is_utf8(std::string("a\0b", 3)));
}

TEST_CASE("all problems are reported together") {
    Json::Value b;
    b["name"] = "  x ";
    b["lat"] = "12";
    b["plate"] = "uk 07-ab 1234";
    b["phone"] = "+91 98765-43210";
    Fields f(b);
    f.text("name", 2, 10);
    f.number("lat", -90, 90);
    f.choice("kind", {"a", "b"});
    CHECK(f.plate("plate").value() == "UK07AB1234");
    CHECK(f.phone("phone").value() == "+919876543210");
    try {
        f.done();
        FAIL("expected an error");
    } catch (const ApiError& e) {
        CHECK(e.status == 422);
        CHECK(e.fields.size() == 3);
    }
}

TEST_CASE("length limits count characters, not bytes") {
    Json::Value b;
    b["name"] = "देहरा";
    Fields f(b);
    f.text("name", 1, 5);
    CHECK_NOTHROW(f.done());
}

TEST_CASE("configuration refuses unsafe production settings") {
    std::map<std::string, std::string> env{{"APP_ENV", "production"}, {"DATABASE_URL", "postgresql://x/y?sslmode=require"},
        {"SUPABASE_URL", "https://p.supabase.co/"}, {"SUPABASE_SECRET_KEY", "sb_secret_x"}, {"APP_URL", "https://motoresq.example"}, {"ALLOWED_ORIGINS", "https://motoresq.example, https://b.example"}};
    auto get = [&](const char* k) { return env.count(k) ? env[k] : std::string(); };
    Config c = Config::load(get);
    CHECK(c.issuer() == "https://p.supabase.co/auth/v1");
    CHECK(c.port == 8787);
    auto rejects = [&](const char* k, const char* v) {
        auto saved = env[k];
        env[k] = v;
        CHECK_THROWS_AS(Config::load(get), std::runtime_error);
        env[k] = saved;
    };
    rejects("DEMO_MODE", "true");
    rejects("ALLOWED_ORIGINS", "*");
    rejects("DATABASE_URL", "postgresql://x/y");
    rejects("SUPABASE_URL", "http://p.supabase.co");
    rejects("SUPABASE_SECRET_KEY", "");
    rejects("DEMO_SPEED", "500");
    rejects("PORT", "80a");
}

TEST_CASE("the public demo takes nothing real") {
    std::map<std::string, std::string> env{{"APP_ENV", "demo"}, {"DEMO_MODE", "true"}, {"DATABASE_URL", "postgresql://u:p@db.example.com/x?sslmode=require"}, {"SUPABASE_URL", "https://p.supabase.co"},
        {"SUPABASE_SECRET_KEY", "x"}, {"APP_URL", "https://demo.example"}, {"ALLOWED_ORIGINS", "https://demo.example"}, {"STRIPE_SECRET_KEY", "sk_test_local_stand_in"}, {"STRIPE_API_BASE", "http://127.0.0.1:12111"}, {"STRIPE_WEBHOOK_SECRET", "w"}};
    auto get = [&](const char* k) { auto i = env.find(k); return i == env.end() ? std::string() : i->second; };
    Config c = Config::load(get);
    CHECK(c.strict());
    CHECK_FALSE(c.production());
    auto rejects = [&](const char* k, const char* v) {
        auto saved = env;
        env[k] = v;
        CHECK_THROWS_AS(Config::load(get), std::runtime_error);
        env = saved;
    };
    rejects("DEMO_MODE", "false");
    rejects("STRIPE_SECRET_KEY", "sk_live_x");
    rejects("STRIPE_SECRET_KEY", "sk_test_real");
    rejects("STRIPE_SECRET_KEY", "");
    rejects("STRIPE_API_BASE", "");
    rejects("STRIPE_API_BASE", "http://127.0.0.1.evil.test");
    rejects("STRIPE_API_BASE", "https://api.stripe.com");
    rejects("EMAIL_API_KEY", "re_x");
    rejects("SUPABASE_URL", "http://p.supabase.co");
    rejects("APP_URL", "http://localhost.evil.test");
    rejects("DATABASE_URL", "postgresql://127.0.0.1@db.example.com/x");
    env["APP_ENV"] = "production";
    CHECK_THROWS_AS(Config::load(get), std::runtime_error);
}

TEST_CASE("tokens and hashes") {
    CHECK(random_token().size() == 43);
    CHECK(random_token() != random_token());
    CHECK(sha256_hex("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
}

TEST_CASE("rate limiter refills over time") {
    TokenBuckets r(60, 2);
    auto t = TokenBuckets::Clock::now();
    CHECK(r.allow("a", t));
    CHECK(r.allow("a", t));
    CHECK_FALSE(r.allow("a", t));
    CHECK(r.allow("b", t));
    CHECK(r.allow("a", t + std::chrono::milliseconds(1100)));
}

TEST_CASE("times") {
    for (auto ok : {"2026-01-31T09:30:00Z", "2026-01-31T09:30:00.123Z", "2024-02-29T23:59:59+05:30"}) CHECK(is_time(ok));
    for (auto bad : {"", "yesterday, probably at noon", "2026-02-31T09:30:00Z", "2026-01-31 09:30:00Z", "2026-01-31T24:00:00Z", "2026-01-31T09:30:00", "2026-01-31T09:30:00.Z", "2026-01-31T09:30:00+0530x"}) CHECK_FALSE(is_time(bad));
}

TEST_CASE("opening hours") {
    auto ok = [](const std::string& s) {
        Json::Value v;
        std::string e;
        std::unique_ptr<Json::CharReader> r(Json::CharReaderBuilder().newCharReader());
        REQUIRE(r->parse(s.data(), s.data() + s.size(), &v, &e));
        return is_hours(v);
    };
    for (auto s : {"{}", R"({"mon":[["09:00","21:00"]]})", R"({"mon":[],"sun":[["22:00","06:00"]]})", R"({"wed":[["00:00","00:00"]]})"}) CHECK(ok(s));
    for (auto s : {"[]", "null", R"({"mon":[]})", R"({"monday":[["09:00","21:00"]]})", R"({"on ":[["09:00","21:00"]]})", R"({"mon":[["9:00","21:00"]]})", R"({"mon":[["09:00","24:00"]]})",
                   R"({"mon":[["09:60","21:00"]]})", R"({"mon":[["09:00"]]})", R"({"mon":[["09:00","12:00"],["13:00","15:00"]]})", R"({"mon":"09:00"})", R"({"mon":[[9,21]]})"}) CHECK_FALSE(ok(s));
}

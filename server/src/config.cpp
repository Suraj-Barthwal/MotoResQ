#include "config.hpp"

#include <cstdlib>
#include <stdexcept>

#include "notify/webpush.hpp"
#include "validate.hpp"

namespace {
std::string trim_slash(std::string s) {
    while (!s.empty() && s.back() == '/') s.pop_back();
    return s;
}
bool on_this_machine(const std::string& url) {
    size_t at = url.find("://");
    if (at == std::string::npos) return false;
    std::string host = url.substr(at + 3, url.find('/', at + 3) - at - 3);
    if (size_t user = host.rfind('@'); user != std::string::npos) host = host.substr(user + 1);
    host = host.substr(0, host.find(':'));
    return host == "127.0.0.1" || host == "localhost";
}
bool flag(const std::string& s) { return s == "1" || s == "true"; }
int number(const std::string& s, int fallback, int lo, int hi, const char* name, std::string& bad) {
    if (s.empty()) return fallback;
    try {
        size_t used = 0;
        int v = std::stoi(s, &used);
        if (used == s.size() && v >= lo && v <= hi) return v;
    } catch (const std::exception&) {
    }
    bad += std::string("\n  ") + name + " must be a number from " + std::to_string(lo) + " to " + std::to_string(hi);
    return fallback;
}
}  // namespace

Config Config::load(const std::function<std::string(const char*)>& get) {
    Config c;
    std::string bad;
    if (auto e = get("APP_ENV"); !e.empty()) c.env = e;
    if (c.env != "development" && c.env != "test" && c.env != "demo" && c.env != "production")
        bad += "\n  APP_ENV must be development, test, demo or production";
    c.port = static_cast<uint16_t>(number(get("PORT"), 8787, 1, 65535, "PORT", bad));
    c.db_connections = number(get("DB_CONNECTIONS"), 8, 1, 50, "DB_CONNECTIONS", bad);
    c.database_url = get("DATABASE_URL");
    c.supabase_url = trim_slash(get("SUPABASE_URL"));
    c.supabase_secret = get("SUPABASE_SECRET_KEY");
    c.demo_speed = number(get("DEMO_SPEED"), 4, 1, 60, "DEMO_SPEED", bad);
    c.stripe_key = trim(get("STRIPE_SECRET_KEY"));
    c.stripe_webhook_secrets = trim(get("STRIPE_WEBHOOK_SECRET"));
    if (auto u = trim_slash(get("STRIPE_API_BASE")); !u.empty()) c.stripe_api = u;
    if (!c.stripe_key.empty() && c.stripe_key.rfind("sk_", 0) != 0 && c.stripe_key.rfind("rk_", 0) != 0)
        bad += "\n  STRIPE_SECRET_KEY must start with sk_ or rk_. The pk_ key belongs in the client";
    c.vapid_private = trim(get("VAPID_PRIVATE_KEY"));
    if (!c.vapid_private.empty() && !push::keys_from(c.vapid_private)) bad += "\n  VAPID_PRIVATE_KEY is not valid. Make one with: node tools/vapid.mjs";
    c.email_key = trim(get("EMAIL_API_KEY"));
    c.email_from = trim(get("EMAIL_FROM"));
    if (auto u = trim_slash(get("EMAIL_API_BASE")); !u.empty()) c.email_api = u;
    if (!c.email_key.empty() && c.email_from.find('@') == std::string::npos) bad += "\n  EMAIL_FROM is missing, for example MotoResQ <help@your-domain>";
    c.app_url = trim_slash(get("APP_URL"));
    if (auto d = get("DATA_DIR"); !d.empty()) c.data_dir = trim_slash(d);
    c.trust_proxy = flag(get("TRUST_PROXY"));
    c.demo_mode = flag(get("DEMO_MODE"));
    std::string list = get("ALLOWED_ORIGINS");
    for (size_t at = 0; at < list.size();) {
        size_t comma = std::min(list.find(',', at), list.size());
        if (auto o = trim_slash(trim(list.substr(at, comma - at))); !o.empty()) c.allowed_origins.push_back(o);
        at = comma + 1;
    }
    if (c.database_url.empty()) bad += "\n  DATABASE_URL is missing";
    if (c.supabase_url.rfind("http", 0) != 0) bad += "\n  SUPABASE_URL is missing or not a URL";
    if (c.app_url.rfind("http", 0) != 0) bad += "\n  APP_URL is missing or not a URL";
    if (c.allowed_origins.empty()) bad += "\n  ALLOWED_ORIGINS is missing";
    for (auto& o : c.allowed_origins)
        if (o == "*") bad += "\n  ALLOWED_ORIGINS must list exact origins, not *";
    if (c.production()) {
        if (c.demo_mode) bad += "\n  DEMO_MODE cannot be used when APP_ENV is production";
        if (c.stripe_api != "https://api.stripe.com") bad += "\n  STRIPE_API_BASE cannot be used in production";
        if (c.email_api != "https://api.resend.com") bad += "\n  EMAIL_API_BASE cannot be used in production";
    }
    if (c.demo_site()) {
        // The demo never touches real money or real people, so anything real is refused.
        if (!c.demo_mode) bad += "\n  DEMO_MODE must be true when APP_ENV is demo";
        if (c.stripe_key != "sk_test_local_stand_in" || !on_this_machine(c.stripe_api)) bad += "\n  The demo takes only pretend payments: STRIPE_SECRET_KEY=sk_test_local_stand_in and STRIPE_API_BASE=http://127.0.0.1:12111";
        if (!c.email_key.empty() || !c.vapid_private.empty()) bad += "\n  The demo sends no emails or push messages: remove EMAIL_API_KEY and VAPID_PRIVATE_KEY";
    }
    if (c.strict()) {
        // A demo may also be tried out on one machine; production may not.
        auto safe = [&](const std::string& url) { return url.rfind("https://", 0) == 0 || (c.demo_site() && on_this_machine(url)); };
        if (!c.stripe_key.empty() && c.stripe_webhook_secrets.empty()) bad += "\n  STRIPE_WEBHOOK_SECRET is missing";
        if (c.supabase_secret.empty()) bad += "\n  SUPABASE_SECRET_KEY is missing";
        if (!safe(c.supabase_url)) bad += "\n  SUPABASE_URL must use https";
        if (!safe(c.app_url)) bad += "\n  APP_URL must use https";
        if (!(c.demo_site() && on_this_machine(c.database_url)) && (c.database_url.find("sslmode=") == std::string::npos || c.database_url.find("sslmode=disable") != std::string::npos))
            bad += "\n  DATABASE_URL must end with ?sslmode=require";
        for (auto& o : c.allowed_origins)
            if (!safe(o)) bad += "\n  ALLOWED_ORIGINS must use https";
    }
    if (!bad.empty()) throw std::runtime_error("Configuration problems:" + bad);
    return c;
}

Config Config::from_environment() {
    return load([](const char* name) {
#ifdef _MSC_VER
        char* v = nullptr;
        size_t n = 0;
        _dupenv_s(&v, &n, name);
        std::string out = v ? v : "";
        free(v);
        return out;
#else
        const char* v = std::getenv(name);
        return std::string(v ? v : "");
#endif
    });
}

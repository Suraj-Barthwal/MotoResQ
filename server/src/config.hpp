#pragma once
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

struct Config {
    std::string env = "development";  // development, test, demo (the public one) or production
    uint16_t port = 8787;
    std::string database_url;
    int db_connections = 8;
    std::string supabase_url;          // no trailing slash
    std::string supabase_secret;       // sends live updates and signs photo links; never logged
    std::vector<std::string> allowed_origins;
    std::string app_url;               // where invite and share links point
    std::string data_dir = "server/data";  // road graphs and places
    bool trust_proxy = false;          // read the client address from CF-Connecting-IP
    bool demo_mode = false;            // enables the driver simulator; refused in production

    double demo_speed = 4;             // how much faster than real time demo drivers go

    std::string stripe_key;              // empty: cash only
    std::string stripe_webhook_secrets;  // comma-separated: our own events, and those of connected accounts
    std::string stripe_api = "https://api.stripe.com";  // only development may point this at the local stand-in

    std::string vapid_private;           // signs push messages; empty: no push
    std::string email_key, email_from;   // empty: no emails
    std::string email_api = "https://api.resend.com";  // only development may point this elsewhere

    bool production() const { return env == "production"; }
    bool demo_site() const { return env == "demo"; }
    bool strict() const { return production() || demo_site(); }  // reachable by anyone
    std::string issuer() const { return supabase_url + "/auth/v1"; }

    // Throws std::runtime_error naming every missing or invalid variable.
    static Config load(const std::function<std::string(const char*)>& get);
    static Config from_environment();
};

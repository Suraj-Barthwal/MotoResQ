// The public demo: a separate site on its own database, where visitors try the customer's side with demo providers and pretend money.
// Everything here depends on APP_ENV=demo. The same program with APP_ENV=production refuses a demo database, and the other way round.
#ifdef _WIN32
#include <winsock2.h>
#include <windows.h>
#endif

#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <set>

#include "api/app.hpp"

namespace api {
namespace {
using namespace drogon;
std::atomic<bool> g_right_database{false};

// Ends the process while its threads are busy. The usual way out waits for them on Windows, sometimes forever.
[[noreturn]] void stop_now() {
    fflush(stdout);
#ifdef _WIN32
    TerminateProcess(GetCurrentProcess(), 1);
#endif
    std::_Exit(1);
}
std::string reason() {
    try { throw; }
    catch (const orm::DrogonDbException& e) { return e.base().what(); }
    catch (const std::exception& e) { return e.what(); }
}
void say(const char* level, const char* what, const std::string& error = "") {
    Json::Value f;
    if (!error.empty()) f["error"] = error;
    log_event(level, what, f);
}

Task<> check_database() {
    try {
        auto r = co_await db()->execSqlCoro("select to_regclass('private.demo_site') is not null");
        if (r[0][0].as<bool>() != config().demo_site()) {
            say("error", config().demo_site() ? "this is not a demo database, stopping" : "this is a demo database, stopping");
            stop_now();
        }
        // The pretend card company forgets everything when it restarts, so the trips it knew go too.
        if (config().demo_site()) {
            co_await db()->execSqlCoro("select private.demo_reset()");
            say("info", "demo data reset");
        }
        g_right_database = true;
    } catch (...) {
        say("error", "could not check the database, will retry", reason());
        app().getLoop()->runAfter(1.0, [] { async_run([]() -> Task<> { co_await check_database(); }); });
    }
}

HttpClientPtr pretend() {
    static const auto c = HttpClient::newHttpClient(config().stripe_api, app().getLoop());
    return c;
}
}  // namespace

bool right_database() { return g_right_database; }

bool open_in_demo(HttpMethod method, const std::string& path) {
    static const std::set<std::pair<HttpMethod, std::string>> open{
        {Get, "/health"}, {Get, "/ready"}, {Get, "/v1/services"}, {Get, "/v1/geocode"}, {Get, "/v1/reverse-geocode"}, {Get, "/v1/providers/nearby"},
        {Get, "/v1/me"}, {Get, "/v1/me/vehicles"}, {Get, "/v1/notifications"}, {Post, "/v1/notifications/read"},
        {Post, "/v1/trips"}, {Get, "/v1/trips"}, {Get, "/v1/trips/active"}, {Get, "/v1/trips/{id}"}, {Get, "/v1/trips/{id}/cancellation"}, {Post, "/v1/trips/{id}/cancel"},
        {Post, "/v1/trips/{id}/retry"}, {Post, "/v1/trips/{id}/pin"}, {Get, "/v1/trips/{id}/route"}, {Get, "/v1/trips/{id}/photos"}, {Get, "/v1/trips/{id}/messages"},
        {Post, "/v1/trips/{id}/payment"}, {Post, "/v1/trips/{id}/payment/check"}, {Post, "/v1/trips/{id}/tip"}, {Get, "/v1/trips/{id}/receipt"}, {Post, "/v1/trips/{id}/ratings"},
        {Post, "/v1/trips/{id}/share"}, {Delete, "/v1/trips/{id}/share"}, {Post, "/v1/share/view"}, {Post, "/v1/webhooks/{id}"}, {Post, "/demo-pay/{id}"}};
    return open.contains({method, path});
}
// Nobody's own words are kept, so nobody can leave a name, a number or something unpleasant.
void drop_free_text(Json::Value& body) {
    for (auto k : {"note", "photo_path", "comment", "vehicle_id"}) if (body.isMember(k)) body.removeMember(k);
    if (body.isMember("destination_name")) body["destination_name"] = "The chosen garage";
}

void start_demo_site() {
    async_run([]() -> Task<> { co_await check_database(); });
    if (!config().demo_site()) return;
    app().getLoop()->runEvery(86400.0, [] {
        async_run([]() -> Task<> {
            try {
                co_await db()->execSqlCoro("select private.demo_reset()");
                say("info", "demo data reset");
            } catch (...) { say("error", "could not reset the demo data", reason()); }
        });
    });
}

// The pretend card company listens inside this machine only. Visitors reach just its card list, through here.
void add_demo_routes() {
    if (!config().demo_site()) return;
    app().registerHandler("/demo-pay/stripe.js", [](HttpRequestPtr) -> Task<HttpResponsePtr> {
        auto req = HttpRequest::newHttpRequest();
        req->setPath("/stripe.js");
        auto out = HttpResponse::newHttpResponse();
        try {
            auto res = co_await pretend()->sendRequestCoro(req, 5.0);
            out->setStatusCode(res->getStatusCode());
            out->setBody(std::string(res->getBody()));
        } catch (const std::exception&) {
            out->setStatusCode(k503ServiceUnavailable);
        }
        out->setContentTypeString("text/javascript; charset=utf-8");
        co_return out;
    }, {Get});
    add({Post, "/demo-pay/{id}", Access::Public, [](CtxPtr c) -> Task<Json::Value> {
        if (c->id != "cards" && c->id != "confirm") not_found();
        static const std::set<std::string> cards{"4000003560000008", "4000003560000123", "4000000000000002", "4000000000009995", "upi"};
        if (c->id == "confirm" && !cards.contains(c->body["card"].asString())) throw ApiError(422, "pretend_cards_only", "Choose one of the pretend cards. Never type a real one.");
        auto req = HttpRequest::newHttpJsonRequest(c->body);
        req->setMethod(Post);
        req->setPath("/_test/" + c->id);
        HttpResponsePtr res;
        try { res = co_await pretend()->sendRequestCoro(req, 5.0); }
        catch (const std::exception&) { throw ApiError(503, "try_again", "The pretend card company is not answering. Try again in a moment."); }
        c->status = res->getStatusCode();
        auto j = res->getJsonObject();
        co_return j ? *j : Json::Value(Json::objectValue);
    }, false});
}
}  // namespace api

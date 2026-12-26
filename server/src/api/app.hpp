// Shared plumbing for every endpoint: identity, errors, limits, transactions.
#pragma once
#include <drogon/drogon.h>

#include <functional>
#include <memory>
#include <string>

#include "auth/jwt.hpp"
#include "config.hpp"
#include "log.hpp"
#include "validate.hpp"

namespace api {
using drogon::Task;
using DbPtr = drogon::orm::DbClientPtr;

// Who is calling. Role and ownership are read from the database on every request, never from the token.
struct Principal {
    std::string id, email, role, provider_id, provider_status, driver_id;
    bool email_verified = false;
};

struct Ctx {
    drogon::HttpRequestPtr req;
    Principal who;             // empty for public endpoints
    std::string id;            // the {id} path segment, when the route has one
    std::string request_id;
    Json::Value body{Json::objectValue};
    int status = 200;          // set by the handler for 201 and similar
    std::string query(const char* k) const { return req->getParameter(k); }
};
using CtxPtr = std::shared_ptr<Ctx>;
using Handler = std::function<Task<Json::Value>(CtxPtr)>;

enum class Access { Public, Signed, SignedIn, Provider, Admin };  // Signed: the handler checks a signature. Provider: owner of an approved provider

struct Route {
    drogon::HttpMethod method;
    std::string path;          // may contain one {id}
    Access access;
    Handler handler;
    bool id_is_uuid = true;
    bool heavy = false;        // runs route searches: a tighter limit per address
};
void add(Route r);

const Config& config();
DbPtr db();

// Runs a statement whose first column is JSON (or null) and returns that value for the first row.
template <typename Client, typename... Args>
Task<Json::Value> json_row(Client c, std::string sql, Args... args) {
    auto r = co_await c->execSqlCoro(sql, args...);
    Json::Value v;
    if (r.empty() || r[0][0].isNull()) co_return v;
    const std::string text = r[0][0].template as<std::string>();
    Json::CharReaderBuilder b;
    std::unique_ptr<Json::CharReader> reader(b.newCharReader());
    std::string err;
    if (!reader->parse(text.data(), text.data() + text.size(), &v, &err)) throw std::runtime_error("bad JSON from database");
    co_return v;
}

// Calls the Supabase project with the secret key. Throws when it cannot be reached.
Task<drogon::HttpResponsePtr> supabase_call(drogon::HttpMethod method, std::string path, Json::Value body, double timeout_s);

using TxPtr = std::shared_ptr<drogon::orm::Transaction>;
using TxBody = std::function<Task<Json::Value>(TxPtr)>;
// Commits when the body returns and waits for the commit; rolls back when it throws.
Task<Json::Value> in_transaction(TxBody body);

// Once this transaction has committed, tells everyone involved that the trip changed.
void touch(const TxPtr& tx, const std::string& trip_id);
// The same for one channel whose owner is about to leave the trip.
void touch_channel(const TxPtr& tx, const std::string& topic, const std::string& trip_id);
// The same for a person with a new notification, whose devices are then sent it too.
bool right_database();  // false until the database is known to belong to this kind of site
bool open_in_demo(drogon::HttpMethod method, const std::string& path);
void drop_free_text(Json::Value& body);
void start_demo_site();
void add_demo_routes();
void touch_user(const TxPtr& tx, const std::string& user_id);
void tell_user(const std::string& user_id);  // at once, when there is no transaction

Task<> audit(TxPtr tx, CtxPtr c, std::string action, std::string entity, std::string entity_id, Json::Value detail = Json::objectValue);

Task<Json::Value> own_provider(DbPtr c, std::string owner);  // the business as its owner sees it, or null

[[noreturn]] void not_found();

void setup(const Config& c);
void start_timers();  // offer deadlines and searches in progress, all read from the database
void load_cities(const std::string& dir);
void add_public_routes();
void add_geo_routes();
void add_trip_routes();
void add_driver_routes();
void add_live_routes();
void add_talk_routes();
void start_simulator();  // does nothing unless demo mode is on
void add_me_routes();
void add_provider_routes();
void add_admin_routes();
void add_desk_routes();        // a provider's documents, hours and ratings, and problems people report
void add_operations_routes();  // an admin's live view, trips, reports, services, settings and figures
}  // namespace api

#include "api/payments.hpp"

#include <atomic>
#include <chrono>
#include <filesystem>
#include <mutex>
#include <set>
#include <unordered_map>

#include "api/live.hpp"
#include "api/notify.hpp"
#include "api/rate_limit.hpp"
#include "crypto.hpp"

namespace api {
namespace {
using namespace drogon;
Config g_config;
DbPtr g_db;
std::unique_ptr<TokenVerifier> g_tokens;
std::atomic<int64_t> g_last_fetch{0};

// Mobile networks put many phones behind one address, so a signed-in person is limited by account.
// The address limit is strict only for anonymous requests; for the rest it just stops floods.
TokenBuckets& per_address() { static TokenBuckets r(3000, 600); return r; }
TokenBuckets& anonymous_per_address() { static TokenBuckets r(300, 120); return r; }
TokenBuckets& per_user() { static TokenBuckets r(300, 120); return r; }
TokenBuckets& heavy() { static TokenBuckets r(120, 60); return r; }  // by account, or by address when anonymous
TokenBuckets& per_user_writes() { static TokenBuckets r(60, 30); return r; }

int64_t now_s() {
    return std::chrono::duration_cast<std::chrono::seconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// Downloads the signing keys. `min_gap` stops forged key ids from triggering a request each.
Task<> refresh_keys(int64_t min_gap) {
    int64_t last = g_last_fetch.load(), now = now_s();
    if (last && now - last < min_gap) co_return;
    if (!g_last_fetch.compare_exchange_strong(last, now)) co_return;
    try {
        auto res = co_await supabase_call(Get, "/auth/v1/.well-known/jwks.json", Json::nullValue, 10.0);
        size_t n = res->getStatusCode() == k200OK ? g_tokens->load_jwks(std::string(res->getBody())) : 0;
        Json::Value f;
        f["keys"] = Json::UInt64(n);
        f["status"] = static_cast<int>(res->getStatusCode());
        log_event(n ? "info" : "error", n ? "signing keys loaded" : "no usable signing keys", f);
    } catch (const std::exception& e) {
        Json::Value f;
        f["error"] = e.what();
        log_event("error", "could not fetch signing keys", f);
    }
}

Task<Principal> identify(HttpRequestPtr req) {
    const std::string& h = req->getHeader("authorization");
    const ApiError denied(401, "not_signed_in", "Please sign in to continue.");
    if (h.rfind("Bearer ", 0) != 0) throw denied;
    std::string token = h.substr(7);
    auto claims = g_tokens->verify(token);
    if (!claims && g_tokens->needs_refresh(token)) {
        co_await refresh_keys(30);
        claims = g_tokens->verify(token);
    }
    if (!claims) throw denied;
    auto r = co_await g_db->execSqlCoro(
        "select p.role::text as role, p.suspended_at is not null as suspended, u.email, (u.email_confirmed_at is not null or u.phone_confirmed_at is not null or (u.is_anonymous and $2::boolean)) as verified, "
        "pr.id::text as provider_id, pr.status::text as provider_status, d.id::text as driver_id "
        "from public.profiles p join auth.users u on u.id = p.id left join public.providers pr on pr.owner_id = p.id "
        "left join public.drivers d on d.user_id = p.id and d.active where p.id = $1::uuid", claims->user_id, std::string(config().demo_site() ? "true" : "false"));
    if (r.empty()) throw denied;  // the account was deleted after the token was issued
    auto row = r[0];
    if (row["suspended"].as<bool>()) throw ApiError(403, "suspended", "This account is suspended. Contact support for help.");
    auto str = [&](const char* k) { return row[k].isNull() ? std::string() : row[k].as<std::string>(); };
    Principal p;
    p.id = claims->user_id;
    p.role = str("role");
    p.email = str("email");
    p.email_verified = row["verified"].as<bool>();
    p.provider_id = str("provider_id");
    p.provider_status = str("provider_status");
    p.driver_id = str("driver_id");
    co_return p;
}

void check_access(Access need, const Principal& p) {
    if (need == Access::Admin && p.role != "admin") throw ApiError(403, "forbidden", "You do not have access to this.");
    if (need == Access::Provider && (p.role != "provider" || p.provider_status != "approved"))
        throw ApiError(403, "forbidden", "This needs an approved provider account.");
}

std::string client_address(const HttpRequestPtr& req) {
    if (g_config.trust_proxy)
        if (const auto& ip = req->getHeader("cf-connecting-ip"); !ip.empty()) return ip;
    return req->peerAddr().toIp();
}

HttpResponsePtr error_response(int status, const std::string& code, const std::string& message, const std::string& rid, const Json::Value& fields) {
    Json::Value j;
    j["error"]["code"] = code;
    j["error"]["message"] = message;
    j["error"]["request_id"] = rid;
    if (!fields.isNull()) j["error"]["fields"] = fields;
    auto res = HttpResponse::newHttpJsonResponse(j);
    res->setStatusCode(static_cast<HttpStatusCode>(status));
    return res;
}

const std::string& origin_if_allowed(const HttpRequestPtr& req) {
    static const std::string none;
    const auto& o = req->getHeader("origin");
    for (auto& a : g_config.allowed_origins) if (a == o) return a;
    return none;
}

Task<HttpResponsePtr> serve(const Route& r, HttpRequestPtr req, std::string id) {
    auto c = std::make_shared<Ctx>();
    c->req = req;
    c->id = std::move(id);
    c->request_id = req->attributes()->get<std::string>("rid");
    HttpResponsePtr res;
    try {
        if (r.path != "/health" && !right_database()) throw ApiError(503, "starting", "MotoResQ is starting. Try again in a moment.");
        if (config().demo_site() && !open_in_demo(r.method, r.path)) throw ApiError(403, "demo_closed", "This is switched off in the demo.");
        const ApiError slow(429, "slow_down", "Too many requests. Wait a moment and try again.");
        std::string caller = client_address(req);
        // Signed callers send bursts from a few addresses, and refusing them would only delay payments.
        if (r.access != Access::Signed && (!per_address().allow(caller) || (r.access == Access::Public && !anonymous_per_address().allow(caller)))) throw slow;
        if (r.access != Access::Public && r.access != Access::Signed) {
            c->who = co_await identify(req);
            req->attributes()->insert("user", c->who.id);
            caller = c->who.id;
            if (!per_user().allow(caller)) throw slow;
            check_access(r.access, c->who);
            if (r.method != Get && !per_user_writes().allow(c->who.id))
                throw ApiError(429, "slow_down", "Too many changes at once. Wait a moment and try again.");
        }
        if (r.heavy && !heavy().allow(caller)) throw slow;
        if (r.id_is_uuid && r.path.find("{id}") != std::string::npos && !is_uuid(c->id)) not_found();
        if (!req->getBody().empty()) {
            auto j = req->getJsonObject();
            if (!j || !j->isObject()) throw ApiError(400, "bad_json", "The request body must be a JSON object.");
            c->body = *j;
        }
        if (config().demo_site()) drop_free_text(c->body);
        Json::Value out = co_await r.handler(c);
        res = HttpResponse::newHttpJsonResponse(out);
        res->setStatusCode(static_cast<HttpStatusCode>(c->status));
    } catch (const ApiError& e) {
        res = error_response(e.status, e.code, e.what(), c->request_id, e.fields);
    } catch (const orm::DrogonDbException& e) {
        // Drogon's pipelined connections leave sqlState() empty, so the message is the only reliable sign.
        if (std::string(e.base().what()).find("duplicate key value violates unique constraint") != std::string::npos) {
            res = error_response(409, "conflict", "This already exists or was just changed by someone else.", c->request_id, Json::nullValue);
        } else {
            Json::Value f;
            f["request_id"] = c->request_id;
            f["error"] = e.base().what();
            log_event("error", "database error", f);
            res = error_response(500, "server_error", "Something went wrong on our side. Please try again.", c->request_id, Json::nullValue);
        }
    } catch (const std::exception& e) {
        Json::Value f;
        f["request_id"] = c->request_id;
        f["error"] = e.what();
        log_event("error", "unhandled error", f);
        res = error_response(500, "server_error", "Something went wrong on our side. Please try again.", c->request_id, Json::nullValue);
    }
    co_return res;
}

// What to tell people once a transaction commits: trip ids, and channels of people leaving a trip.
struct News {
    std::set<std::string> trips;
    std::set<std::pair<std::string, std::string>> leaving;
    std::set<std::string> users;
};
std::mutex g_news_lock;
std::unordered_map<const void*, News> g_news;
News take_news(const void* tx) {
    std::lock_guard<std::mutex> hold(g_news_lock);
    auto n = g_news.extract(tx);
    return n.empty() ? News() : std::move(n.mapped());
}
void tell(News news) {
    for (auto& [topic, trip] : news.leaving) {
        Json::Value j;
        j["trip_id"] = trip;
        broadcast({topic}, "changed", j);
    }
    if (!news.users.empty()) {
        std::vector<std::string> to;
        for (auto& u : news.users) to.push_back("user:" + u);
        broadcast(to, "notification", Json::Value(Json::objectValue));
        async_run([]() -> Task<> { co_await send_pushes(); });
    }
    for (auto& id : news.trips)
        async_run([id]() -> Task<> {
            try { co_await announce(id); }
            catch (const std::exception& e) {
                Json::Value f;
                f["error"] = e.what();
                log_event("error", "could not announce a change", f);
            } catch (const orm::DrogonDbException& e) {
                Json::Value f;
                f["error"] = e.base().what();
                log_event("error", "could not announce a change", f);
            }
        });
}

struct CommitAwaiter : CallbackAwaiter<bool> {
    explicit CommitAwaiter(TxPtr t) : tx(std::move(t)) {}
    void await_suspend(std::coroutine_handle<> h) {
        // Dropping the last reference is what commits; keep it local, since resuming destroys this object.
        TxPtr t = std::move(tx);
        t->setCommitCallback([this, h](bool ok) {
            setValue(ok);
            h.resume();
        });
        t.reset();
    }
    TxPtr tx;
};
}  // namespace

const Config& config() { return g_config; }
DbPtr db() { return g_db; }
void not_found() { throw ApiError(404, "not_found", "We could not find that."); }

void add(Route r) {
    auto route = std::make_shared<const Route>(std::move(r));
    if (route->path.find("{id}") == std::string::npos)
        app().registerHandler(route->path, [route](HttpRequestPtr req) -> Task<HttpResponsePtr> {
            co_return co_await serve(*route, req, "");
        }, {route->method});
    else
        app().registerHandler(route->path, [route](HttpRequestPtr req, std::string id) -> Task<HttpResponsePtr> {
            co_return co_await serve(*route, req, std::move(id));
        }, {route->method});
}

Task<HttpResponsePtr> supabase_call(HttpMethod method, std::string path, Json::Value body, double timeout_s) {
    // A few connections that stay open, so a live update does not wait for a new TLS handshake or for the one before it.
    static const size_t cut = g_config.supabase_url.find('/', g_config.supabase_url.find("://") + 3);
    static const std::vector<HttpClientPtr> clients = [] {
        std::vector<HttpClientPtr> v;
        for (int i = 0; i < 4; i++) v.push_back(HttpClient::newHttpClient(g_config.supabase_url.substr(0, cut), app().getLoop()));
        return v;
    }();
    static std::atomic<size_t> turn{0};
    auto req = body.isNull() ? HttpRequest::newHttpRequest() : HttpRequest::newHttpJsonRequest(body);
    req->setMethod(method);
    req->setPath((cut == std::string::npos ? "" : g_config.supabase_url.substr(cut)) + path);
    if (!g_config.supabase_secret.empty()) req->addHeader("apikey", g_config.supabase_secret);
    co_return co_await clients[turn++ % clients.size()]->sendRequestCoro(req, timeout_s);
}

void touch(const TxPtr& tx, const std::string& trip_id) {
    std::lock_guard<std::mutex> hold(g_news_lock);
    g_news[tx.get()].trips.insert(trip_id);
}
void touch_channel(const TxPtr& tx, const std::string& topic, const std::string& trip_id) {
    std::lock_guard<std::mutex> hold(g_news_lock);
    g_news[tx.get()].leaving.insert({topic, trip_id});
}
void touch_user(const TxPtr& tx, const std::string& user_id) {
    std::lock_guard<std::mutex> hold(g_news_lock);
    g_news[tx.get()].users.insert(user_id);
}
void tell_user(const std::string& user_id) {
    News n;
    n.users.insert(user_id);
    tell(std::move(n));
}

Task<Json::Value> in_transaction(TxBody body) {
    TxPtr tx = co_await g_db->newTransactionCoro();
    const void* key = tx.get();
    std::exception_ptr failed;
    Json::Value out;
    try {
        out = co_await body(tx);
    } catch (...) {
        failed = std::current_exception();
    }
    if (failed) {
        take_news(key);
        tx->rollback();
        std::rethrow_exception(failed);
    }
    News news = take_news(key);  // before the commit, after which another transaction may get the same address
    if (!co_await CommitAwaiter(std::move(tx))) throw std::runtime_error("commit failed");
    tell(std::move(news));
    co_return out;
}

Task<> audit(TxPtr tx, CtxPtr c, std::string action, std::string entity, std::string entity_id, Json::Value detail) {
    co_await tx->execSqlCoro(
        "insert into public.audit_logs (actor_id, action, entity, entity_id, detail, request_id) values ($1::uuid, $2, $3, $4, $5::jsonb, $6)",
        c->who.id, action, entity, entity_id, to_line(detail), c->request_id);
}

void setup(const Config& c) {
    g_config = c;
    g_db = orm::DbClient::newPgClient(c.database_url, static_cast<size_t>(c.db_connections));
    g_db->setTimeout(10.0);
    g_tokens = std::make_unique<TokenVerifier>(c.issuer());

    app().addListener("0.0.0.0", c.port)
        .setThreadNum(4)
        .setClientMaxBodySize(256 * 1024)
        .setClientMaxMemoryBodySize(256 * 1024)
        .setIdleConnectionTimeout(60)
        .enableServerHeader(false)
        .enableSession(false)
        // Bodies stay in memory (same limit as above); Drogon still insists on creating this folder.
        .setUploadPath((std::filesystem::temp_directory_path() / "motoresq").string())
        .setLogLevel(trantor::Logger::kWarn);

    app().registerPreRoutingAdvice([](const HttpRequestPtr& req, AdviceCallback&& stop, AdviceChainCallback&& next) {
        req->attributes()->insert("rid", random_token(12));
        req->attributes()->insert("t0", std::chrono::steady_clock::now());
        if (req->method() != Options) return next();
        auto res = HttpResponse::newHttpResponse();
        res->setStatusCode(origin_if_allowed(req).empty() ? k403Forbidden : k204NoContent);
        stop(res);
    });
    app().registerPreSendingAdvice([](const HttpRequestPtr& req, const HttpResponsePtr& res) {
        res->addHeader("X-Content-Type-Options", "nosniff");
        res->addHeader("X-Frame-Options", "DENY");
        res->addHeader("Referrer-Policy", "no-referrer");
        res->addHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
        res->addHeader("Cache-Control", "no-store");
        res->addHeader("Vary", "Origin");
        if (g_config.strict()) res->addHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
        if (const auto& o = origin_if_allowed(req); !o.empty()) {
            res->addHeader("Access-Control-Allow-Origin", o);
            res->addHeader("Access-Control-Expose-Headers", "X-Request-Id");
            if (req->method() == Options) {
                res->addHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE");
                res->addHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Idempotency-Key");
                res->addHeader("Access-Control-Max-Age", "600");
            }
        }
        auto at = req->attributes();
        if (!at->find("rid")) return;
        res->addHeader("X-Request-Id", at->get<std::string>("rid"));
        if (req->path() == "/health" || req->method() == Options) return;
        Json::Value f;
        f["request_id"] = at->get<std::string>("rid");
        f["method"] = req->getMethodString();
        f["path"] = req->path();
        f["status"] = static_cast<int>(res->getStatusCode());
        f["ms"] = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - at->get<std::chrono::steady_clock::time_point>("t0")).count();
        if (at->find("user")) f["user"] = at->get<std::string>("user");
        log_event("info", "request", f);
    });
    app().setCustomErrorHandler([](HttpStatusCode code, const HttpRequestPtr& req) {
        std::string rid = req && req->attributes()->find("rid") ? req->attributes()->get<std::string>("rid") : "";
        bool missing = code == k404NotFound || code == k405MethodNotAllowed;
        return error_response(code, missing ? "not_found" : "bad_request",
                              missing ? "We could not find that." : "The request could not be handled.", rid, Json::nullValue);
    });
    app().registerBeginningAdvice([] {
        auto tick = [](int64_t gap) { async_run([gap]() -> Task<> { co_await refresh_keys(gap); }); };
        tick(0);
        app().getLoop()->runEvery(600.0, [tick] { tick(0); });
        // Until the first successful load, keep trying more often than the regular schedule.
        start_demo_site();
        start_timers();
        start_payments();
        start_simulator();
        start_notifications();
        app().getLoop()->runEvery(15.0, [tick] { if (!g_tokens->ready()) tick(0); });
    });

    add_public_routes();
    drogon::app().setFloatPrecisionInJson(7, "decimal");
    add_geo_routes();
    add_trip_routes();
    add_payment_routes();
    add_driver_routes();
    add_live_routes();
    add_talk_routes();
    add_me_routes();
    add_provider_routes();
    add_admin_routes();
    add_desk_routes();
    add_operations_routes();
    add_notify_routes();
    add_demo_routes();
}
}  // namespace api

#include "notify/channels.hpp"

namespace notify {
namespace {
using namespace drogon;
class Resend final : public Mailer {
public:
    explicit Resend(MailSettings s) : s_(std::move(s)), client_(HttpClient::newHttpClient(s_.api_base, app().getLoop())) {}
    Task<Sent> send(Email m) override {
        Json::Value j;
        j["from"] = s_.from;
        j["to"].append(m.to);
        j["subject"] = m.subject;
        j["html"] = m.html;
        j["text"] = m.text;
        auto req = HttpRequest::newHttpJsonRequest(j);
        req->setMethod(Post);
        req->setPath("/emails");
        req->addHeader("Authorization", "Bearer " + s_.api_key);
        req->addHeader("Idempotency-Key", m.key);
        Sent out;
        try {
            auto res = co_await client_->sendRequestCoro(req, 15.0);
            int code = res->getStatusCode();
            out.ok = code >= 200 && code < 300;
            out.again = code == 429 || code >= 500 || code == 401 || code == 403;  // a wrong key or sender can be corrected
            if (!out.ok) out.error = "status " + std::to_string(code) + ": " + std::string(res->getBody()).substr(0, 300);
        } catch (const std::exception& e) {
            out.again = true;
            out.error = e.what();
        }
        co_return out;
    }
private:
    MailSettings s_;
    HttpClientPtr client_;
};
}  // namespace
std::unique_ptr<Mailer> resend(const MailSettings& s) { return std::make_unique<Resend>(s); }
}  // namespace notify

// Ways to reach people outside the app. Each is an interface, so a company can be replaced without touching the callers.
#pragma once
#include <drogon/drogon.h>

#include <memory>
#include <string>

namespace notify {
using drogon::Task;

struct Sent { bool ok = false, again = false; std::string error; };  // again: worth another try with the same key

struct Email { std::string to, subject, html, text, key; };  // key: repeating a send with it never delivers twice
struct Mailer {
    virtual ~Mailer() = default;
    virtual Task<Sent> send(Email m) = 0;
};
struct MailSettings { std::string api_key, from, api_base; };
std::unique_ptr<Mailer> resend(const MailSettings& s);

// Text messages. Nothing implements this yet: Indian operators need a registered sender and templates first (TRAI DLT).
struct Texter {
    virtual ~Texter() = default;
    virtual Task<Sent> send(std::string phone, std::string text, std::string key) = 0;
};
}  // namespace notify

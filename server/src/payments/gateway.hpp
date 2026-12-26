// What the server needs from a payment company. Stripe is one implementation; another, such as Razorpay, only has to provide these.
#pragma once
#include <drogon/drogon.h>

#include <cstdint>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>

namespace pay {
using drogon::Task;

// `unsure`: no clear answer came back, so it may have happened. Repeat it with the same key. Otherwise it was refused.
struct Error : std::runtime_error {
    bool unsure;
    std::string code;
    Error(bool u, std::string c, const std::string& message) : std::runtime_error(message), unsure(u), code(std::move(c)) {}
};

enum class Status { Created, NeedsAction, Authorised, Captured, Released, Expired };
struct Intent {
    std::string id, reference;   // reference: our payment id
    Status status = Status::Created;
    std::string client_secret;   // for the customer's browser only; never stored or logged
    int64_t amount = 0, received = 0, refunded = 0, commission_refunded = 0;
    int64_t held_until = 0;      // unix time, 0 when unknown
    std::string charge, method, problem, problem_code;
};
struct NewIntent {
    std::string reference, customer, description;
    int64_t amount = 0, commission = 0;
    bool hold = false;           // charge later, up to `amount`
    std::string destination;     // the provider's account, or empty when the platform keeps their share for them
};
struct RefundResult { std::string id, status, intent; int64_t amount = 0; };   // status: pending, succeeded or failed
struct Account { std::string id; bool ready = false, submitted = false; };
struct Payout { std::string id, status; int64_t amount = 0, arrival = 0; };
struct Dispute { std::string intent, status; };
struct Event { std::string id, type, object, intent, account; bool live = false; };

struct Gateway {
    virtual ~Gateway() = default;
    virtual const char* name() const = 0;
    virtual bool live() const = 0;
    // Every call that changes something takes a key: repeating it with the same key never does it twice.
    virtual Task<Intent> create(NewIntent n, std::string key) = 0;
    virtual Task<Intent> intent(std::string id) = 0;
    virtual Task<Intent> capture(std::string id, int64_t amount, int64_t commission, std::string key) = 0;
    virtual Task<Intent> release(std::string id) = 0;
    // `split`: the provider and the platform each give back their part.
    virtual Task<RefundResult> refund(std::string intent, int64_t amount, bool split, bool commission, std::string key) = 0;
    virtual Task<RefundResult> refund_state(std::string id) = 0;
    virtual Task<Dispute> dispute(std::string id) = 0;
    virtual Task<std::string> create_customer(std::string email, std::string name, std::string user_id) = 0;
    // Lets the customer's browser show, save and remove their own cards.
    virtual Task<std::string> saved_cards(std::string customer) = 0;
    virtual Task<std::string> create_account(std::string email, std::string business, std::string provider_id) = 0;
    virtual Task<Account> account(std::string id) = 0;
    virtual Task<std::string> onboarding_link(std::string account, std::string back, std::string again) = 0;
    virtual Task<std::string> dashboard_link(std::string account) = 0;
    virtual Task<Payout> payout(std::string id, std::string account) = 0;
    // Nothing when the signature is wrong or too old.
    virtual std::optional<Event> event(const std::string& body, const std::string& signature, int64_t now) const = 0;
};

struct StripeSettings { std::string secret_key, webhook_secrets, api_base; };
std::unique_ptr<Gateway> stripe(const StripeSettings& s);

// Checks a Stripe-Signature header against any of the comma-separated secrets.
bool signature_ok(const std::string& body, const std::string& header, const std::string& secrets, int64_t now);
}  // namespace pay

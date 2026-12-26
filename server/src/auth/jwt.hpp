// Verifies Supabase access tokens against the project's published signing keys (JWKS).
#pragma once
#include <chrono>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>

struct Claims {
    std::string user_id, email;
};

class TokenVerifier {
public:
    explicit TokenVerifier(std::string issuer) : issuer_(std::move(issuer)) {}
    // Replaces the key set. Returns the number of usable keys; a document with none is ignored.
    size_t load_jwks(const std::string& json);
    // nullopt when the token is malformed, expired, wrongly signed or not for signed-in users.
    std::optional<Claims> verify(const std::string& token) const;
    // True when the token names a key we do not hold, which means the keys may have been rotated.
    bool needs_refresh(const std::string& token) const;
    bool ready() const { return !keys()->empty(); }

private:
    struct Key { std::string alg, pem; };
    using Keys = std::map<std::string, Key>;
    std::shared_ptr<const Keys> keys() const;

    std::string issuer_;
    mutable std::mutex m_;
    std::shared_ptr<const Keys> keys_ = std::make_shared<Keys>();
};

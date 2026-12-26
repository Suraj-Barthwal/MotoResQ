#include "auth/jwt.hpp"

#include <jwt-cpp/traits/open-source-parsers-jsoncpp/defaults.h>

#include "validate.hpp"

std::shared_ptr<const TokenVerifier::Keys> TokenVerifier::keys() const {
    std::lock_guard<std::mutex> lock(m_);
    return keys_;
}

size_t TokenVerifier::load_jwks(const std::string& json) {
    auto next = std::make_shared<Keys>();
    try {
        auto set = jwt::parse_jwks(json);
        for (const auto& k : set) {
            try {
                if (!k.has_key_id()) continue;
                std::string type = k.get_key_type();
                if (type == "EC" && k.get_curve() == "P-256") {
                    (*next)[k.get_key_id()] = {"ES256", jwt::helper::create_public_key_from_ec_components(
                        k.get_curve(), k.get_jwk_claim("x").as_string(), k.get_jwk_claim("y").as_string())};
                } else if (type == "RSA") {
                    (*next)[k.get_key_id()] = {"RS256", jwt::helper::create_public_key_from_rsa_components(
                        k.get_jwk_claim("n").as_string(), k.get_jwk_claim("e").as_string())};
                }
            } catch (const std::exception&) {
                // One unusable key must not take the others down.
            }
        }
    } catch (const std::exception&) {
        return 0;
    }
    if (next->empty()) return 0;
    std::lock_guard<std::mutex> lock(m_);
    keys_ = next;
    return keys_->size();
}

bool TokenVerifier::needs_refresh(const std::string& token) const {
    try {
        auto t = jwt::decode(token);
        std::string alg = t.get_algorithm();
        return (alg == "ES256" || alg == "RS256") && t.has_key_id() && !keys()->count(t.get_key_id());
    } catch (const std::exception&) {
        return false;
    }
}

std::optional<Claims> TokenVerifier::verify(const std::string& token) const {
    if (token.size() > 8192) return std::nullopt;
    try {
        auto t = jwt::decode(token);
        if (!t.has_key_id() || !t.has_expires_at() || !t.has_subject()) return std::nullopt;
        auto set = keys();
        auto it = set->find(t.get_key_id());
        // The algorithm comes from our key, never from the token.
        if (it == set->end() || t.get_algorithm() != it->second.alg) return std::nullopt;
        auto v = jwt::verify().with_issuer(issuer_).with_audience("authenticated").leeway(10);
        if (it->second.alg == "ES256") v.allow_algorithm(jwt::algorithm::es256(it->second.pem));
        else v.allow_algorithm(jwt::algorithm::rs256(it->second.pem));
        v.verify(t);
        if (!t.has_payload_claim("role") || t.get_payload_claim("role").as_string() != "authenticated") return std::nullopt;
        Claims c;
        c.user_id = t.get_subject();
        if (!is_uuid(c.user_id)) return std::nullopt;
        if (t.has_payload_claim("email")) c.email = t.get_payload_claim("email").as_string();
        return c;
    } catch (const std::exception&) {
        return std::nullopt;
    }
}

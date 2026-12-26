// Web push: the message encryption of RFC 8291 and the sender identification (VAPID) of RFC 8292.
#pragma once
#include <cstdint>
#include <optional>
#include <string>

namespace push {
std::string to_base64url(const std::string& bytes);
std::optional<std::string> from_base64url(const std::string& text);  // nothing when malformed; padding is accepted

struct Keys { std::string public_key, private_key; };  // raw bytes: a 65-byte point and a 32-byte number
std::optional<Keys> keys_from(const std::string& private_base64url);  // works out the public key
Keys new_keys();

struct Subscription { std::string endpoint, p256dh, auth; };  // the last two as the browser gives them, base64url

// Only the push services of real browsers, so nobody can make this server call an address of their choice.
bool endpoint_ok(const std::string& url, bool allow_local);
bool subscription_ok(const Subscription& s, bool allow_local);
std::string origin_of(const std::string& url);

// The body to send with Content-Encoding aes128gcm. The one-time keys and salt are chosen here unless a test gives them.
std::string encrypt(const std::string& text, const Subscription& s, const Keys& once, const std::string& salt);
std::string encrypt(const std::string& text, const Subscription& s);
// The Authorization header.
std::string vapid(const std::string& endpoint, const Keys& ours, const std::string& subject, int64_t now);
}  // namespace push

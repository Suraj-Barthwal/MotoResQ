#include "notify/webpush.hpp"

#include <openssl/bn.h>
#include <openssl/core_names.h>
#include <openssl/ec.h>
#include <openssl/ecdsa.h>
#include <openssl/evp.h>
#include <openssl/hmac.h>
#include <openssl/param_build.h>
#include <openssl/rand.h>

#include <memory>
#include <stdexcept>
#include <vector>

namespace push {
namespace {
template <typename T, void (*F)(T*)>
struct Free { void operator()(T* p) const { F(p); } };
using Key = std::unique_ptr<EVP_PKEY, Free<EVP_PKEY, EVP_PKEY_free>>;
using KeyCtx = std::unique_ptr<EVP_PKEY_CTX, Free<EVP_PKEY_CTX, EVP_PKEY_CTX_free>>;
using Num = std::unique_ptr<BIGNUM, Free<BIGNUM, BN_free>>;
using Group = std::unique_ptr<EC_GROUP, Free<EC_GROUP, EC_GROUP_free>>;
using Point = std::unique_ptr<EC_POINT, Free<EC_POINT, EC_POINT_free>>;

const unsigned char* u(const std::string& s) { return reinterpret_cast<const unsigned char*>(s.data()); }
unsigned char* u(std::string& s) { return reinterpret_cast<unsigned char*>(s.data()); }
void need(bool ok) { if (!ok) throw std::runtime_error("push encryption failed"); }
std::string random_bytes(int n) {
    std::string s(static_cast<size_t>(n), '\0');
    need(RAND_bytes(u(s), n) == 1);
    return s;
}

Group curve() { return Group(EC_GROUP_new_by_curve_name(NID_X9_62_prime256v1)); }
bool on_curve(const std::string& point) {
    if (point.size() != 65 || point[0] != 4) return false;
    Group g = curve();
    Point p(EC_POINT_new(g.get()));
    return EC_POINT_oct2point(g.get(), p.get(), u(point), point.size(), nullptr) == 1;
}

// An OpenSSL key from raw bytes; without a private part it can only be the other side of an exchange.
Key make_key(const std::string& point, const std::string& secret) {
    std::unique_ptr<OSSL_PARAM_BLD, Free<OSSL_PARAM_BLD, OSSL_PARAM_BLD_free>> b(OSSL_PARAM_BLD_new());
    Num n(secret.empty() ? nullptr : BN_bin2bn(u(secret), static_cast<int>(secret.size()), nullptr));
    need(OSSL_PARAM_BLD_push_utf8_string(b.get(), OSSL_PKEY_PARAM_GROUP_NAME, "prime256v1", 0) == 1);
    need(OSSL_PARAM_BLD_push_octet_string(b.get(), OSSL_PKEY_PARAM_PUB_KEY, point.data(), point.size()) == 1);
    if (n) need(OSSL_PARAM_BLD_push_BN(b.get(), OSSL_PKEY_PARAM_PRIV_KEY, n.get()) == 1);
    std::unique_ptr<OSSL_PARAM, Free<OSSL_PARAM, OSSL_PARAM_free>> params(OSSL_PARAM_BLD_to_param(b.get()));
    KeyCtx c(EVP_PKEY_CTX_new_from_name(nullptr, "EC", nullptr));
    EVP_PKEY* k = nullptr;
    need(c && EVP_PKEY_fromdata_init(c.get()) == 1 && EVP_PKEY_fromdata(c.get(), &k, n ? EVP_PKEY_KEYPAIR : EVP_PKEY_PUBLIC_KEY, params.get()) == 1);
    return Key(k);
}

std::string shared_secret(const Keys& mine, const std::string& theirs) {
    Key a = make_key(mine.public_key, mine.private_key), b = make_key(theirs, "");
    KeyCtx c(EVP_PKEY_CTX_new(a.get(), nullptr));
    std::string out(32, '\0');
    size_t n = out.size();
    need(c && EVP_PKEY_derive_init(c.get()) == 1 && EVP_PKEY_derive_set_peer(c.get(), b.get()) == 1 && EVP_PKEY_derive(c.get(), u(out), &n) == 1 && n == 32);
    return out;
}

std::string hmac(const std::string& key, const std::string& text) {
    std::string out(32, '\0');
    unsigned n = 0;
    need(HMAC(EVP_sha256(), key.data(), static_cast<int>(key.size()), u(text), text.size(), u(out), &n) && n == 32);
    return out;
}
// HKDF for results of at most 32 bytes, which is one round.
std::string hkdf(const std::string& salt, const std::string& secret, const std::string& info, size_t n) { return hmac(hmac(salt, secret), info + '\x01').substr(0, n); }
}  // namespace

std::string to_base64url(const std::string& in) {
    const char* abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    std::string out;
    unsigned acc = 0;
    int bits = 0;
    for (unsigned char b : in) {
        acc = (acc << 8 | b) & 0xffff;
        for (bits += 8; bits >= 6;) out += abc[acc >> (bits -= 6) & 63];
    }
    if (bits) out += abc[acc << (6 - bits) & 63];
    return out;
}
std::optional<std::string> from_base64url(const std::string& text) {
    std::string out;
    unsigned acc = 0;
    int bits = 0;
    size_t end = text.find('=');
    if (end != std::string::npos && (text.size() - end > 2 || text.find_first_not_of('=', end) != std::string::npos)) return std::nullopt;
    for (char ch : text.substr(0, end)) {
        int v = ch >= 'A' && ch <= 'Z' ? ch - 'A' : ch >= 'a' && ch <= 'z' ? ch - 'a' + 26 : ch >= '0' && ch <= '9' ? ch - '0' + 52 : ch == '-' || ch == '+' ? 62 : ch == '_' || ch == '/' ? 63 : -1;
        if (v < 0) return std::nullopt;
        acc = (acc << 6 | static_cast<unsigned>(v)) & 0xffff;
        if ((bits += 6) >= 8) out += static_cast<char>(acc >> (bits -= 8) & 255);
    }
    if (bits >= 6) return std::nullopt;
    return out;
}

std::optional<Keys> keys_from(const std::string& text) {
    auto secret = from_base64url(text);
    if (!secret || secret->size() != 32) return std::nullopt;
    Group g = curve();
    Num n(BN_bin2bn(u(*secret), 32, nullptr));
    if (BN_is_zero(n.get()) || BN_cmp(n.get(), EC_GROUP_get0_order(g.get())) >= 0) return std::nullopt;
    Point p(EC_POINT_new(g.get()));
    Keys k{std::string(65, '\0'), *secret};
    if (EC_POINT_mul(g.get(), p.get(), n.get(), nullptr, nullptr, nullptr) != 1 ||
        EC_POINT_point2oct(g.get(), p.get(), POINT_CONVERSION_UNCOMPRESSED, u(k.public_key), 65, nullptr) != 65) return std::nullopt;
    return k;
}
Keys new_keys() {
    for (;;)
        if (auto k = keys_from(to_base64url(random_bytes(32)))) return *k;
}

std::string origin_of(const std::string& url) {
    size_t at = url.find("://");
    return at == std::string::npos ? "" : url.substr(0, url.find('/', at + 3));
}
bool endpoint_ok(const std::string& url, bool allow_local) {
    if (url.size() > 1000) return false;
    for (unsigned char c : url) if (c <= 32 || c >= 127 || c == '\\' || c == '"') return false;
    const std::string origin = origin_of(url);
    if (origin.size() >= url.size()) return false;
    if (allow_local && origin.rfind("http://127.0.0.1:", 0) == 0) return origin.find_first_not_of("0123456789", 17) == std::string::npos;
    if (origin.rfind("https://", 0) != 0) return false;
    const std::string host = origin.substr(8);
    if (host.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789.-") != std::string::npos) return false;  // so no port, no user name
    if (host == "fcm.googleapis.com") return true;
    for (const char* end : {".push.services.mozilla.com", ".push.apple.com", ".notify.windows.com"})
        if (host.ends_with(end)) return true;
    return false;
}
bool subscription_ok(const Subscription& s, bool allow_local) {
    auto key = from_base64url(s.p256dh), auth = from_base64url(s.auth);
    return endpoint_ok(s.endpoint, allow_local) && key && on_curve(*key) && auth && auth->size() == 16;
}

std::string encrypt(const std::string& text, const Subscription& s, const Keys& once, const std::string& salt) {
    constexpr size_t kRecord = 4096;
    auto theirs = from_base64url(s.p256dh), auth = from_base64url(s.auth);
    need(theirs && auth && salt.size() == 16 && text.size() <= 3500);
    std::string ikm = hkdf(*auth, shared_secret(once, *theirs), std::string("WebPush: info") + '\0' + *theirs + once.public_key, 32);
    std::string key = hkdf(salt, ikm, std::string("Content-Encoding: aes128gcm") + '\0', 16);
    std::string nonce = hkdf(salt, ikm, std::string("Content-Encoding: nonce") + '\0', 12);
    std::string plain = text + '\x02', sealed(plain.size() + 16, '\0');  // 2 marks the last record
    std::unique_ptr<EVP_CIPHER_CTX, Free<EVP_CIPHER_CTX, EVP_CIPHER_CTX_free>> c(EVP_CIPHER_CTX_new());
    int n = 0, m = 0;
    need(c && EVP_EncryptInit_ex(c.get(), EVP_aes_128_gcm(), nullptr, u(key), u(nonce)) == 1 && EVP_EncryptUpdate(c.get(), u(sealed), &n, u(plain), static_cast<int>(plain.size())) == 1 &&
         EVP_EncryptFinal_ex(c.get(), u(sealed) + n, &m) == 1 && EVP_CIPHER_CTX_ctrl(c.get(), EVP_CTRL_GCM_GET_TAG, 16, u(sealed) + plain.size()) == 1);
    std::string head = salt;
    for (int shift = 24; shift >= 0; shift -= 8) head += static_cast<char>(kRecord >> shift & 255);
    return head + static_cast<char>(once.public_key.size()) + once.public_key + sealed;
}
std::string encrypt(const std::string& text, const Subscription& s) { return encrypt(text, s, new_keys(), random_bytes(16)); }

std::string vapid(const std::string& endpoint, const Keys& ours, const std::string& subject, int64_t now) {
    const std::string what = to_base64url(R"({"typ":"JWT","alg":"ES256"})") + "." +
        to_base64url("{\"aud\":\"" + origin_of(endpoint) + "\",\"exp\":" + std::to_string(now + 12 * 3600) + ",\"sub\":\"" + subject + "\"}");
    Key k = make_key(ours.public_key, ours.private_key);
    std::unique_ptr<EVP_MD_CTX, Free<EVP_MD_CTX, EVP_MD_CTX_free>> c(EVP_MD_CTX_new());
    size_t n = 0;
    need(c && EVP_DigestSignInit(c.get(), nullptr, EVP_sha256(), nullptr, k.get()) == 1 && EVP_DigestSign(c.get(), nullptr, &n, u(what), what.size()) == 1);
    std::string der(n, '\0');
    need(EVP_DigestSign(c.get(), u(der), &n, u(what), what.size()) == 1);
    const unsigned char* at = u(static_cast<const std::string&>(der));
    std::unique_ptr<ECDSA_SIG, Free<ECDSA_SIG, ECDSA_SIG_free>> sig(d2i_ECDSA_SIG(nullptr, &at, static_cast<long>(n)));
    std::string raw(64, '\0');
    need(sig && BN_bn2binpad(ECDSA_SIG_get0_r(sig.get()), u(raw), 32) == 32 && BN_bn2binpad(ECDSA_SIG_get0_s(sig.get()), u(raw) + 32, 32) == 32);
    return "vapid t=" + what + "." + to_base64url(raw) + ", k=" + to_base64url(ours.public_key);
}
}  // namespace push

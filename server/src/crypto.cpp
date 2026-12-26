#include "crypto.hpp"

#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/hmac.h>
#include <openssl/rand.h>

#include <stdexcept>
#include <vector>

std::string random_token(size_t bytes) {
    std::vector<unsigned char> raw(bytes);
    if (RAND_bytes(raw.data(), static_cast<int>(bytes)) != 1) throw std::runtime_error("random source failed");
    const char* abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    std::string out;
    unsigned acc = 0;
    int bits = 0;
    for (unsigned char b : raw) {
        acc = (acc << 8 | b) & 0xffff;
        bits += 8;
        while (bits >= 6) out += abc[acc >> (bits -= 6) & 63];
    }
    if (bits) out += abc[acc << (6 - bits) & 63];
    return out;
}

namespace {
std::string hex_of(const unsigned char* md, unsigned n) {
    const char* digits = "0123456789abcdef";
    std::string out;
    for (unsigned i = 0; i < n; i++) { out += digits[md[i] >> 4]; out += digits[md[i] & 15]; }
    return out;
}
}  // namespace

std::string hmac_sha256_hex(const std::string& key, const std::string& text) {
    unsigned char md[EVP_MAX_MD_SIZE];
    unsigned n = 0;
    if (!HMAC(EVP_sha256(), key.data(), static_cast<int>(key.size()), reinterpret_cast<const unsigned char*>(text.data()), text.size(), md, &n)) throw std::runtime_error("hmac failed");
    return hex_of(md, n);
}
bool same_text(const std::string& a, const std::string& b) { return a.size() == b.size() && CRYPTO_memcmp(a.data(), b.data(), a.size()) == 0; }

std::string sha256_hex(const std::string& text) {
    unsigned char md[EVP_MAX_MD_SIZE];
    unsigned n = 0;
    if (EVP_Digest(text.data(), text.size(), md, &n, EVP_sha256(), nullptr) != 1) throw std::runtime_error("sha256 failed");
    return hex_of(md, n);
}

std::string random_pick(const std::string& abc, size_t n) {
    const size_t limit = 256 - 256 % abc.size();  // values above this would favour the first letters
    std::string out;
    while (out.size() < n) {
        unsigned char b = 0;
        if (RAND_bytes(&b, 1) != 1) throw std::runtime_error("random source failed");
        if (b < limit) out += abc[b % abc.size()];
    }
    return out;
}

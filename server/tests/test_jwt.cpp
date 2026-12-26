#include <doctest/doctest.h>
#include <jwt-cpp/traits/open-source-parsers-jsoncpp/defaults.h>
#include <openssl/bn.h>
#include <openssl/core_names.h>
#include <openssl/evp.h>
#include <openssl/pem.h>

#include "auth/jwt.hpp"

namespace {
const char* kIss = "https://p.supabase.co/auth/v1";
const char* kSub = "d0000000-0000-4000-8000-000000000001";

struct TestKey {
    std::string priv, pub, jwks;
    explicit TestKey(const std::string& kid) {
        EVP_PKEY* k = EVP_EC_gen("P-256");
        priv = pem([&](BIO* b) { PEM_write_bio_PrivateKey(b, k, nullptr, nullptr, 0, nullptr, nullptr); });
        pub = pem([&](BIO* b) { PEM_write_bio_PUBKEY(b, k); });
        jwks = R"({"keys":[{"kty":"EC","crv":"P-256","alg":"ES256","kid":")" + kid + R"(","x":")" + coord(k, OSSL_PKEY_PARAM_EC_PUB_X) +
               R"(","y":")" + coord(k, OSSL_PKEY_PARAM_EC_PUB_Y) + R"("}]})";
        EVP_PKEY_free(k);
    }
    template <typename F> static std::string pem(F f) {
        BIO* b = BIO_new(BIO_s_mem());
        f(b);
        char* p;
        long n = BIO_get_mem_data(b, &p);
        std::string s(p, static_cast<size_t>(n));
        BIO_free(b);
        return s;
    }
    static std::string coord(EVP_PKEY* k, const char* name) {
        BIGNUM* n = nullptr;
        EVP_PKEY_get_bn_param(k, name, &n);
        std::string raw(32, '\0');
        BN_bn2binpad(n, reinterpret_cast<unsigned char*>(raw.data()), 32);
        BN_free(n);
        return jwt::base::trim<jwt::alphabet::base64url>(jwt::base::encode<jwt::alphabet::base64url>(raw));
    }
};

auto token(const std::string& kid = "k1", const std::string& iss = kIss, const std::string& role = "authenticated", int ttl = 60) {
    return jwt::create().set_key_id(kid).set_issuer(iss).set_audience("authenticated").set_subject(kSub)
        .set_expires_at(std::chrono::system_clock::now() + std::chrono::seconds(ttl))
        .set_payload_claim("role", jwt::claim(role)).set_payload_claim("email", jwt::claim(std::string("a@example.com")));
}
}  // namespace

TEST_CASE("access tokens") {
    TestKey good("k1"), other("k1");
    TokenVerifier v(kIss);
    auto es = jwt::algorithm::es256(good.pub, good.priv);
    CHECK_FALSE(v.verify(token().sign(es)));  // no keys yet
    CHECK(v.needs_refresh(token().sign(es)));
    REQUIRE(v.load_jwks(good.jwks) == 1);

    auto c = v.verify(token().sign(es));
    REQUIRE(c);
    CHECK(c->user_id == kSub);
    CHECK(c->email == "a@example.com");

    CHECK_FALSE(v.verify(token("k1", kIss, "authenticated", -60).sign(es)));       // expired
    CHECK_FALSE(v.verify(token("k1", "https://evil.example").sign(es)));           // other issuer
    CHECK_FALSE(v.verify(token("k1", kIss, "service_role").sign(es)));             // not a person
    CHECK_FALSE(v.verify(token("k1", kIss, "anon").sign(es)));
    CHECK_FALSE(v.verify(token().sign(jwt::algorithm::es256(other.pub, other.priv))));  // wrong key, same id
    CHECK_FALSE(v.verify(token().sign(jwt::algorithm::none{})));
    CHECK_FALSE(v.verify(token().sign(jwt::algorithm::hs256(good.pub))));          // algorithm confusion
    CHECK_FALSE(v.verify("not.a.token"));
    CHECK_FALSE(v.needs_refresh(token().sign(es)));

    // A broken key document must not lock everyone out.
    CHECK(v.load_jwks("{}") == 0);
    CHECK(v.load_jwks("<html>") == 0);
    CHECK(v.verify(token().sign(es)));
}

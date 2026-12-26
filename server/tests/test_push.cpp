#include <doctest/doctest.h>

#include "notify/webpush.hpp"

TEST_CASE("push messages are encrypted exactly as in the example of RFC 8291") {
    auto once = push::keys_from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw");
    REQUIRE(once);
    CHECK(push::to_base64url(once->public_key) == "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
    push::Subscription s{"https://push.example.net/push/JzLQ3raZJfFBR0aqvOMsLrt54w4rJUsV", "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", "BTBZMqHH6r4Tts7J_aSIgg"};
    CHECK(push::to_base64url(push::encrypt("When I grow up, I want to be a watermelon", s, *once, *push::from_base64url("DGv6ra1nlYgDCS1FRnbzlw"))) ==
          "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
    CHECK(push::encrypt("a", s) != push::encrypt("a", s));
}

TEST_CASE("push goes only to the push services of browsers") {
    for (auto ok : {"https://fcm.googleapis.com/fcm/send/a:b", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/x", "https://wns2-sg2p.notify.windows.com/w/?token=a"}) CHECK(push::endpoint_ok(ok, false));
    for (auto bad : {"", "https://fcm.googleapis.com", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.test/x", "https://evil.test/x", "https://fcm.googleapis.com@evil.test/x", "https://fcm.googleapis.com:8080/x",
                     "https://127.0.0.1/x", "http://127.0.0.1:9/x", "https://evilpush.apple.com/x", "https://fcm.googleapis.com/a b", "https://169.254.169.254/latest"}) CHECK_FALSE(push::endpoint_ok(bad, false));
    CHECK(push::endpoint_ok("http://127.0.0.1:9100/x", true));
    CHECK_FALSE(push::endpoint_ok("http://127.0.0.1:9100@evil.test/x", true));
    CHECK_FALSE(push::endpoint_ok("http://localhost:9100/x", true));
    push::Subscription s{"https://web.push.apple.com/x", "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", "BTBZMqHH6r4Tts7J_aSIgg"};
    CHECK(push::subscription_ok(s, false));
    s.p256dh[10] = s.p256dh[10] == 'A' ? 'B' : 'A';  // no longer a point on the curve
    CHECK_FALSE(push::subscription_ok(s, false));
}

TEST_CASE("push keys and base64url") {
    for (auto bad : {"", "AAAA", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "_____________________________________________w"}) CHECK_FALSE(push::keys_from(bad));
    CHECK(push::from_base64url("aGk=") == "hi");
    for (auto bad : {"a", "a b", "aG=k", "aGk==="}) CHECK_FALSE(push::from_base64url(bad));
    auto k = push::new_keys();
    CHECK(push::vapid("https://web.push.apple.com/x", k, "https://a.test", 1798700000).rfind("vapid t=eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9.", 0) == 0);
}

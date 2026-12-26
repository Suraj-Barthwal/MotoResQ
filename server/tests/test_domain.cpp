#include <doctest/doctest.h>

#include <chrono>
#include <stdexcept>

#include "domain/matching.hpp"
#include "domain/pricing.hpp"
#include "routing/city.hpp"

TEST_CASE("3 litres of petrol, 2.34 km away") {
    Quote q = make_quote({7900, 1200, 9500}, 2340, 300);
    CHECK(q.base_paise == 7900);
    CHECK(q.distance_paise == 2800);  // Rs 28.08
    CHECK(q.items_paise == 28500);
    CHECK(q.total_paise == 39200);
}

TEST_CASE("quote lines are whole rupees and always add up") {
    for (int64_t m = 0; m < 30000; m += 371) for (int64_t q : {0, 50, 125, 1000}) {
        Quote x = make_quote({24900, 1433, 9517}, m, q);
        CHECK(x.total_paise == x.base_paise + x.distance_paise + x.items_paise);
        CHECK(x.distance_paise % 100 == 0);
        CHECK(x.items_paise % 100 == 0);
        CHECK(std::abs(x.distance_paise * 1000 - 1433 * m) <= 50000);
    }
    CHECK_THROWS_AS(make_quote({1, 1, 1}, -5, 0), std::invalid_argument);
}

TEST_CASE("ranking: arrival first, then rating and acceptance") {
    Candidate fast{300, 0, 0, 0, 0}, slow{900, 500, 100, 200, 200};
    CHECK(match_score(fast) < match_score(slow));
    Candidate good{300, 480, 100, 0, 0}, poor{300, 300, 100, 0, 0};
    CHECK(match_score(good) < match_score(poor));
    Candidate keen{300, 0, 0, 100, 95}, flaky{300, 0, 0, 100, 20};
    CHECK(match_score(keen) < match_score(flaky));
    CHECK(match_score({300, 5, 1, 0, 0}) > match_score({300, 500, 100, 0, 0}));  // one 5-star rating proves little
}

TEST_CASE("polylines match the published example") {
    CHECK(encode_polyline({{38.5, -120.2}, {40.7, -120.95}, {43.252, -126.453}}) == "_p~iF~ps|U_ulLnnqC_mqNvxq`@");
}

TEST_CASE("places and routes in Dehradun") {
    Cities all;
    all.load(DATA_DIR);
    Pt centre(30.3245, 78.0418);
    const City* c = all.at(centre);
    REQUIRE(c);
    CHECK(all.at(Pt(28.6, 77.2)) == nullptr);
    CHECK_THROWS(Cities().load("no/such/folder"));
    auto hits = c->search("clock tower", &centre, 5);
    REQUIRE_FALSE(hits.empty());
    CHECK(haversine_m(hits[0].pos, centre) < 1500);
    CHECK(c->search("zzzzqq", &centre, 5).empty());
    CHECK_FALSE(c->search("rajpur", nullptr, 5).empty());
    CHECK_FALSE(c->describe(centre).empty());

    auto t0 = std::chrono::steady_clock::now();
    for (int i = 0; i < 20; i++) c->graph.route(Pt(30.29 + i * 0.002, 78.00), Pt(30.36, 78.07));
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count() / 20;
    MESSAGE("average A* search: " << ms << " ms");
    CHECK(ms < 100);
}

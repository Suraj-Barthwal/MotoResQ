#include <doctest/doctest.h>

#include <random>

#include "routing/graph.hpp"

TEST_CASE("A* finds the same cost as Dijkstra on the real Dehradun graph") {
    RoadGraph g;
    std::string err;
    REQUIRE_MESSAGE(g.load(GRAPH_FILE, err), err);
    std::mt19937 rng(42);
    std::uniform_real_distribution<double> lat(30.27, 30.39), lng(77.98, 78.09);
    long astar = 0, dijkstra = 0;
    for (int i = 0; i < 40; i++) {
        Pt a(lat(rng), lng(rng)), b(lat(rng), lng(rng));
        Route x = g.route(a, b), y = g.route(a, b, 1.0, false);
        REQUIRE(x.ok);
        REQUIRE(y.ok);
        CHECK(x.total_s() == doctest::Approx(y.total_s()).epsilon(1e-5));
        CHECK(x.total_m() >= haversine_m(a, b) * 0.999);
        astar += x.explored;
        dijkstra += y.explored;
    }
    CHECK(astar < dijkstra);
}

TEST_CASE("one-way streets make some trips asymmetric") {
    RoadGraph g;
    std::string err;
    REQUIRE(g.load(GRAPH_FILE, err));
    std::mt19937 rng(7);
    std::uniform_real_distribution<double> lat(30.30, 30.34), lng(78.02, 78.06);
    int different = 0;
    for (int i = 0; i < 20; i++) {
        Pt a = g.snap(Pt(lat(rng), lng(rng))), b = g.snap(Pt(lat(rng), lng(rng)));
        if (std::abs(g.route(a, b).total_s() - g.route(b, a).total_s()) > 1) different++;
    }
    CHECK(different > 0);
}

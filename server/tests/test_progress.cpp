#include <doctest/doctest.h>

#include "domain/progress.hpp"

namespace {
const RoadGraph& roads() {
    static RoadGraph g;
    static std::string err;
    static bool ok = g.load(GRAPH_FILE, err);
    REQUIRE(ok);
    return g;
}
const Pt from(30.3245, 78.0418), to(30.2878, 77.9980);
Progress start() {
    Progress p;
    p.leg = roads().route(from, to);
    REQUIRE(p.leg.ok);
    p.begin(from);
    return p;
}
}  // namespace

TEST_CASE("driving along the route counts down to zero without a new route") {
    Progress p = start();
    double last = p.left_m(), total = p.leg.total_s();
    CHECK(last == doctest::Approx(p.leg.total_m()));
    for (double s = 0; s < total; s += 4) {
        CHECK(p.follow(p.leg.at(s), 10, 4));
        CHECK(p.left_m() <= last + 40);
        CHECK(std::abs(p.left_s() - (total - s)) < 25);
        last = p.left_m();
    }
    CHECK(p.follow(to, 10, 4));
    CHECK(p.left_s() < 5);
    CHECK(p.left_m() < 30);
}

TEST_CASE("one wild reading is ignored, two in a row ask for a new route") {
    Progress p = start();
    Pt away(p.leg.at(100).lat + 0.004, p.leg.at(100).lng + 0.004);
    REQUIRE(p.follow(p.leg.at(100), 10, 100));
    CHECK(p.follow(away, 10, 4));
    CHECK(p.follow(p.leg.at(104), 10, 4));
    CHECK(p.follow(away, 10, 4));
    CHECK_FALSE(p.follow(away, 10, 4));
}

TEST_CASE("after a long silence the driver is found further along") {
    Progress p = start();
    REQUIRE(p.leg.total_s() > 400);
    CHECK(p.follow(p.leg.at(350), 10, 350));
    CHECK(std::abs(p.at_s - 350) < 10);
}

TEST_CASE("a U-turn on the same road does not hold the driver back") {
    Progress p;
    p.leg.ok = true;
    // 1.1 km up a road and back down the same road, 10 m/s.
    p.leg.pts = {Pt(30.30, 78.00), Pt(30.31, 78.00), Pt(30.30, 78.00)};
    p.leg.secs = {0, 111, 222};
    p.leg.metres = {0, 1112, 2224};
    p.begin(p.leg.pts[0]);
    for (double step : {4.0, 40.0}) {
        p.at_s = 0;
        for (double s = step; s <= 222 + step; s += step) {
            CHECK(p.follow(p.leg.at(s), 10, step));
            CHECK(std::abs(p.at_s - std::min(s, 222.0)) <= 2 * step);
        }
        CHECK(p.left_s() < 1);
    }
}

TEST_CASE("each stage has the right stop") {
    CHECK(std::string(leg_of(State::DriverAssigned, {true, false})) == "pickup");
    CHECK(std::string(leg_of(State::DriverAssigned, {false, false})) == "customer");
    CHECK(std::string(leg_of(State::PickedUp, {true, false})) == "customer");
    CHECK(std::string(leg_of(State::Transporting, {false, true})) == "destination");
    CHECK(std::string(leg_of(State::Arrived, {false, true})) == "");
    CHECK(std::string(leg_of(State::Accepted, {true, false})) == "");
}

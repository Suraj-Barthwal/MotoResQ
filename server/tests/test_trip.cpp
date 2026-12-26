#include <doctest/doctest.h>

#include <vector>

#include "domain/pricing.hpp"
#include "domain/trip.hpp"

namespace {
const Flow kFuel{true, false}, kRepair{false, false}, kTow{false, true};
std::vector<State> all() {
    std::vector<State> v;
    for (int i = 0; i <= static_cast<int>(State::NoProviderFound); i++) v.push_back(static_cast<State>(i));
    return v;
}
std::vector<State> drive(Flow f) {
    std::vector<State> v{State::DriverAssigned};
    while (auto n = next_stage(v.back(), f)) {
        CHECK(can_move(v.back(), *n, Actor::Driver, f));
        v.push_back(*n);
    }
    return v;
}
}  // namespace

TEST_CASE("each service has its own driver stages") {
    using S = State;
    CHECK(drive(kFuel) == std::vector<S>{S::DriverAssigned, S::EnRouteToPickup, S::PickedUp, S::EnRouteToCustomer, S::Arrived, S::InService, S::Completed});
    CHECK(drive(kRepair) == std::vector<S>{S::DriverAssigned, S::EnRouteToCustomer, S::Arrived, S::InService, S::Completed});
    CHECK(drive(kTow) == std::vector<S>{S::DriverAssigned, S::EnRouteToCustomer, S::Arrived, S::InService, S::Transporting, S::Completed});
}

TEST_CASE("names round-trip and end states are final for everyone") {
    for (State s : all()) {
        CHECK(state_from(name(s)) == s);
        for (State to : all()) for (Actor a : {Actor::Customer, Actor::Provider, Actor::Driver, Actor::System}) for (Flow f : {kFuel, kRepair, kTow}) {
            if (!is_open(s)) CHECK_FALSE(can_move(s, to, a, f));
            // Only the driver finishes a job, and only the provider accepts one.
            if (to == State::Completed && a != Actor::Driver) CHECK_FALSE(can_move(s, to, a, f));
            if (to == State::Accepted && (a != Actor::Provider || s != State::Offered)) CHECK_FALSE(can_move(s, to, a, f));
        }
    }
    CHECK_FALSE(state_from("nonsense"));
}

TEST_CASE("cancelling") {
    for (State s : {State::Searching, State::Offered, State::Accepted, State::DriverAssigned, State::EnRouteToPickup, State::PickedUp, State::EnRouteToCustomer, State::Arrived})
        CHECK(can_move(s, State::CancelledByCustomer, Actor::Customer, kFuel));
    CHECK_FALSE(can_move(State::InService, State::CancelledByCustomer, Actor::Customer, kFuel));
    // A provider who backs out before the work starts causes a new search, never a dead end.
    for (State s : {State::Accepted, State::DriverAssigned, State::PickedUp, State::EnRouteToCustomer, State::Arrived}) {
        CHECK(can_move(s, State::Searching, Actor::Provider, kFuel));
        CHECK_FALSE(can_move(s, State::CancelledByProvider, Actor::Provider, kFuel));
    }
    CHECK(can_move(State::InService, State::CancelledByProvider, Actor::Provider, kFuel));
    CHECK_FALSE(can_move(State::Searching, State::Searching, Actor::Provider, kFuel));
    CHECK_FALSE(can_move(State::Searching, State::DriverAssigned, Actor::Provider, kFuel));
}

TEST_CASE("a driver can be swapped only before anything is collected") {
    CHECK(can_move(State::EnRouteToPickup, State::DriverAssigned, Actor::Provider, kFuel));
    CHECK_FALSE(can_move(State::PickedUp, State::DriverAssigned, Actor::Provider, kFuel));
    CHECK_FALSE(can_move(State::EnRouteToCustomer, State::DriverAssigned, Actor::Provider, kFuel));
    CHECK(can_move(State::EnRouteToCustomer, State::DriverAssigned, Actor::Provider, kRepair));
    CHECK_FALSE(can_move(State::Arrived, State::DriverAssigned, Actor::Provider, kRepair));
}

TEST_CASE("a cheaper provider lowers the price, a dearer one never raises it") {
    Quote dear = make_quote({10000, 1000, 9500}, 5000, 300);
    CHECK(capped(dear, dear.total_paise).discount_paise == 0);
    Quote c = capped(dear, dear.total_paise - 1500);
    CHECK(c.total_paise == dear.total_paise - 1500);
    CHECK(c.base_paise + c.distance_paise + c.items_paise - c.discount_paise == c.total_paise);
    CHECK(capped(dear, dear.total_paise + 9900).total_paise == dear.total_paise);
}

TEST_CASE("commission rounds down to a paisa and the parts add up") {
    CHECK(commission_paise(39200, 1500) == 5880);
    CHECK(commission_paise(101, 1500) == 15);
    CHECK(commission_paise(39200, 0) == 0);
}

TEST_CASE("an admin can only end a trip, never move it on") {
    for (int s = 0; s <= static_cast<int>(State::NoProviderFound); s++)
        for (int to = 0; to <= static_cast<int>(State::NoProviderFound); to++) {
            State a = static_cast<State>(s), b = static_cast<State>(to);
            bool want = is_open(a) && b == (a <= State::Offered ? State::CancelledByCustomer : State::CancelledByProvider);
            CHECK(can_move(a, b, Actor::Admin, kFuel) == want);
        }
}

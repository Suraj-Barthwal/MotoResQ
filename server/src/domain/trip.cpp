#include "domain/trip.hpp"

#include <iterator>

namespace {
constexpr const char* kStates[] = {
    "searching", "offered", "accepted", "driver_assigned", "en_route_to_pickup", "picked_up", "en_route_to_customer", "arrived",
    "in_service", "transporting", "completed", "cancelled_by_customer", "cancelled_by_provider", "no_provider_found"};
}

const char* name(State s) { return kStates[static_cast<int>(s)]; }
const char* name(Actor a) {
    constexpr const char* names[] = {"customer", "provider", "driver", "system", "admin"};
    return names[static_cast<int>(a)];
}
std::optional<State> state_from(const std::string& s) {
    for (int i = 0; i < static_cast<int>(std::size(kStates)); i++)
        if (s == kStates[i]) return static_cast<State>(i);
    return std::nullopt;
}

bool is_open(State s) { return s < State::Completed; }

std::optional<State> next_stage(State from, Flow f) {
    switch (from) {
        case State::DriverAssigned: return f.needs_pickup ? State::EnRouteToPickup : State::EnRouteToCustomer;
        case State::EnRouteToPickup: return State::PickedUp;
        case State::PickedUp: return State::EnRouteToCustomer;
        case State::EnRouteToCustomer: return State::Arrived;
        case State::Arrived: return State::InService;
        case State::InService: return f.transports ? State::Transporting : State::Completed;
        case State::Transporting: return State::Completed;
        default: return std::nullopt;
    }
}

bool can_change_driver(State s, Flow f) {
    return s == State::DriverAssigned || s == State::EnRouteToPickup || (s == State::EnRouteToCustomer && !f.needs_pickup);
}
bool stock_is_reserved(State s) { return s == State::Accepted || s == State::DriverAssigned || s == State::EnRouteToPickup; }
bool has_set_off(State s) { return s >= State::EnRouteToPickup && s <= State::Transporting; }

bool can_move(State from, State to, Actor who, Flow f) {
    if (!is_open(from)) return false;
    switch (who) {
        case Actor::Customer:
            // Once the work has started, stopping is a dispute rather than a cancellation.
            return to == State::CancelledByCustomer && from <= State::Arrived;
        case Actor::Provider:
            if (from == State::Offered) return to == State::Accepted || to == State::Searching;
            if (from == State::Accepted) return to == State::DriverAssigned || to == State::Searching;
            // Backing out before the work starts sends the trip to someone else; after that it ends.
            if (from <= State::Arrived) return to == State::Searching ? from > State::Offered : to == State::DriverAssigned && can_change_driver(from, f);
            return to == State::CancelledByProvider;
        case Actor::Driver:
            return next_stage(from, f) == to;
        case Actor::System:
            if (from == State::Searching) return to == State::Offered || to == State::NoProviderFound;
            if (from == State::Offered) return to == State::Searching;
            return from == State::Accepted && to == State::DriverAssigned;
        case Actor::Admin:
            // Ends a trip that is stuck. Before anyone accepted there is no provider to name.
            return to == (from <= State::Offered ? State::CancelledByCustomer : State::CancelledByProvider);
    }
    return false;
}

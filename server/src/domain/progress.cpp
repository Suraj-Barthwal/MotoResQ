#include "domain/progress.hpp"

#include <algorithm>
#include <limits>

const char* leg_of(State s, Flow f) {
    switch (s) {
        case State::DriverAssigned: return f.needs_pickup ? "pickup" : "customer";
        case State::EnRouteToPickup: return "pickup";
        case State::PickedUp:
        case State::EnRouteToCustomer: return "customer";
        case State::Transporting: return "destination";
        default: return "";
    }
}

void Progress::begin(Pt from) {
    at_s = 0;
    strays = 0;
    start_gap_m = leg.project(from, 0, std::numeric_limits<double>::max(), nullptr);
}

bool Progress::follow(Pt p, double accuracy_m, double elapsed_s) {
    double s = at_s;
    // Ahead as far as they could have driven, but not at a later pass of the same road.
    double off = leg.project(p, at_s, at_s + 60 + 3 * elapsed_s, &s);
    // A little behind, for jitter, only when that fits clearly better: after a U-turn both passes fit equally well.
    double back = at_s;
    if (double gap = leg.project(p, std::max(0.0, at_s - 20), at_s, &back); gap + 15 < off) {
        off = gap;
        s = back;
    }
    if (off > std::clamp(accuracy_m * 1.5, 50.0, 150.0) + start_gap_m) return ++strays < 2;  // one wild reading proves nothing
    strays = 0;
    at_s = s;
    return true;
}

double Progress::left_s() const { return std::max(0.0, leg.total_s() - at_s); }
double Progress::left_m() const {
    double m = 0;
    leg.at(at_s, nullptr, &m);
    return std::max(0.0, m);
}

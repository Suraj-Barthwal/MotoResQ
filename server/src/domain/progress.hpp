// How far along its route a driver is, and when the route no longer fits.
#pragma once
#include "domain/trip.hpp"
#include "routing/graph.hpp"

// Where a driver is heading in this state: "pickup", "customer", "destination", or "" when standing still.
const char* leg_of(State s, Flow f);

struct Progress {
    Route leg;             // to the next stop
    double at_s = 0;       // travel time already covered
    double after_s = 0;    // from there on to the customer, including the time spent collecting
    double after_m = 0;
    double start_gap_m = 0;  // a driver parked off the road starts this far from the line
    int strays = 0;

    void begin(Pt from);
    // Takes a position measured `elapsed_s` after the last one. False: the driver took another way, find a new route.
    bool follow(Pt p, double accuracy_m, double elapsed_s);
    double left_s() const;
    double left_m() const;
};

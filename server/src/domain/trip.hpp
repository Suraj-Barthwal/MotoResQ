// The trip state machine: which changes exist and who may make them. Nothing else decides this.
#pragma once
#include <optional>
#include <string>

enum class State {
    Searching, Offered, Accepted, DriverAssigned, EnRouteToPickup, PickedUp, EnRouteToCustomer, Arrived, InService,
    Transporting, Completed, CancelledByCustomer, CancelledByProvider, NoProviderFound
};
enum class Actor { Customer, Provider, Driver, System, Admin };

struct Flow {
    bool needs_pickup = false;  // something is collected first, such as fuel
    bool transports = false;    // the vehicle or person is taken somewhere afterwards
};

const char* name(State s);
const char* name(Actor a);
std::optional<State> state_from(const std::string& s);

bool is_open(State s);
bool can_move(State from, State to, Actor who, Flow flow);
// The one stage a driver moves to next, when it is the driver's turn.
std::optional<State> next_stage(State from, Flow flow);
// A different driver can still take over: nothing has been collected and nobody has arrived.
bool can_change_driver(State s, Flow flow);
// Stock set aside for the trip has not left the shop yet.
bool stock_is_reserved(State s);
// True once a driver has set off, which is when a cancellation may cost something.
bool has_set_off(State s);

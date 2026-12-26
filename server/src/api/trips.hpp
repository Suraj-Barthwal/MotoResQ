// One trip: locking it, moving it between states, and handing it from one provider to the next.
// Lock order everywhere: trip, then provider, then driver, then stock.
#pragma once
#include "api/app.hpp"
#include "domain/trip.hpp"
#include "routing/graph.hpp"

namespace api {
struct Trip {
    std::string id, service, item, customer, provider, driver, payment_method, pin, quantity;
    State status = State::Searching;
    Flow flow;
    int64_t total_paise = 0;
    int pin_attempts = 0;
};

// Holds the row until the transaction ends, so changes to one trip happen strictly one after another.
Task<Trip> lock_trip(TxPtr tx, std::string id);
// Applies one allowed change and records it. Throws 409 wrong_state otherwise. `t` must outlive the call.
Task<> move(TxPtr tx, Trip& t, State to, Actor who, std::string actor_id, Json::Value detail = Json::objectValue, const Pt* at = nullptr);
// Gives reserved stock back and detaches the provider and driver, ready for a new search.
Task<> give_back_stock(TxPtr tx, const Trip& t);
// Empty driver_id: the nearest free one. Returns false when nobody is free.
Task<bool> assign_driver(TxPtr tx, Trip& t, std::string driver_id, Actor who, std::string actor_id);

// Offers a searching trip to the best provider who has not seen it, or ends the search. Safe to call at any time.
Task<> dispatch(std::string trip_id);
// Returns the trip id. An empty provider_id is the demo provider answering by itself.
Task<std::string> accept_offer(std::string offer_id, std::string provider_id, std::string actor_id);
Task<> decline_offer(std::string offer_id, std::string provider_id, std::string actor_id);

// What one participant may see: customer, provider or driver.
Task<Json::Value> trip_view(std::string id, std::string role);
// The caller's part in this trip; not_found for everyone else.
Task<std::string> role_in(std::string trip_id, Principal who);
}  // namespace api

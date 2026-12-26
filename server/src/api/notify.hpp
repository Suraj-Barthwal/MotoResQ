// Telling people what happened: the list in the app, push messages to their devices, and receipts by email.
// A notification is written in the same transaction as the change it reports, and sent after the commit.
#pragma once
#include "api/trips.hpp"

namespace api {
// `data` holds values only (names, amounts); the client owns the wording.
Task<> notify(TxPtr tx, std::string user, std::string kind, std::string trip_id, Json::Value data);
// Everyone who should hear that this trip moved. Called with the trip already in its new state.
Task<> notify_move(TxPtr tx, const Trip& t, State from, Actor who, std::string actor_id, const Json::Value& detail);
// The driver is a couple of minutes away. Said once per driver.
Task<> notify_near(std::string trip_id);
Task<> send_pushes();
void start_notifications();
void add_notify_routes();
}  // namespace api

// Live progress of running trips, and sending updates to the people on them through Supabase Realtime.
#pragma once
#include "api/trips.hpp"

namespace api {
// Sends to private channels ("user:<id>" or "provider:<id>"). Never throws and never holds up the caller:
// a lost update is repaired by the client asking again.
void broadcast(const std::vector<std::string>& topics, const std::string& event, const Json::Value& payload);
// The channels of everyone on this trip now.
Task<std::vector<std::string>> channels(std::string trip_id);

// Works out progress from the driver's saved position, saves it and tells everyone. Returns it, or null when nobody is driving.
Task<Json::Value> track(std::string trip_id, double accuracy_m = 20, bool tell = true);
// Tells everyone that a trip changed, after bringing its progress up to date.
Task<> announce(std::string trip_id);
// For the simulator: the point `seconds` further along the current leg. False at its end or when there is no route yet.
bool drive_on(const std::string& trip_id, double seconds, Pt& at, double& heading);
}  // namespace api

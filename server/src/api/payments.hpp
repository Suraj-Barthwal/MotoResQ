// Money for trips. The database records what should happen, in the same transaction as the trip change that caused it.
// A timer then carries it out at the payment company, so nothing is lost or done twice when either side fails.
#pragma once
#include "api/trips.hpp"

namespace api {
bool cards_available();
// Called after every trip change that can affect money, inside that transaction.
Task<> settle_payments(TxPtr tx, const Trip& t);
Task<Json::Value> receipt(std::string trip_id);  // null while nothing has been paid
void start_payments();
void add_payment_routes();
}  // namespace api

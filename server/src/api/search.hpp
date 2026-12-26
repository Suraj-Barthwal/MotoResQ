// Finding who can take a request, how soon they arrive and what it costs. Used to browse, to book and to re-match.
#pragma once
#include <vector>

#include "api/app.hpp"
#include "domain/pricing.hpp"
#include "routing/city.hpp"

namespace api {
using Drive = ::Route;  // api::Route is an endpoint

const City& city_at(Pt p);  // throws outside_service_area
Pt point(Fields& f, const char* lat, const char* lng);
Json::Value whole(double v);
Json::Value quote_json(const Quote& q);
// Runs a route search on a worker thread, so it never holds up other requests.
Task<> on_worker(std::function<void()> work);

constexpr double kCollectSeconds = 180;  // finding the pump attendant, filling and paying

struct Search {
    std::string service, item;
    Pt at, dest;
    bool has_dest = false, needs_pickup = false;
    double quantity = 0;
    int radius_m = 20000;
    std::string trip;       // leave out providers this trip was already offered to
    std::string preferred;  // include this provider whatever the radius
};
struct Found {
    Json::Value row;
    Drive drive;           // what the customer watches: driver to customer, through the pump when collecting
    double charged_m = 0;  // provider to customer, then on to the destination for a tow
    double eta = 0, score = 0;
    Quote quote;
};

Search read_search(Fields& f);
// Checks the choices against the catalogue and fills in what the service needs. Throws with every problem found.
Task<> check_search(Search& s, Fields& f);
// Best first.
Task<std::vector<Found>> find_providers(Search s);
}  // namespace api

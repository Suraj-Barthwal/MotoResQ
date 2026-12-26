#include "domain/matching.hpp"

double match_score(const Candidate& c) {
    // Newcomers start from a typical record (4.2 stars, 80% accepted) that real history gradually replaces.
    double rating = (c.rating_sum + 4.2 * 5) / (c.rating_count + 5);
    double accepted = (c.offers_accepted + 0.8 * 10) / (c.offers_received + 10);
    // One extra minute keeps rating relevant when two providers are both around the corner.
    return (c.eta_seconds + 60) * (1 + 0.08 * (4.2 - rating) + 0.25 * (0.8 - accepted));
}

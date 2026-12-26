// Ranking of providers for one request.
#pragma once

struct Candidate {
    double eta_seconds = 0;
    int rating_sum = 0, rating_count = 0;
    int offers_received = 0, offers_accepted = 0;
};
// Lower is better. Arrival time dominates; rating and acceptance move it by at most about 30%.
double match_score(const Candidate& c);

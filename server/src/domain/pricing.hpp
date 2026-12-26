// The only place a price is calculated. All amounts are integer paise.
#pragma once
#include <cstdint>

struct Tariff {
    int64_t base_paise = 0, per_km_paise = 0, item_price_paise = 0;
};
struct Quote {
    int64_t base_paise = 0, distance_paise = 0, items_paise = 0, discount_paise = 0, total_paise = 0;
    int64_t distance_m = 0;
};
// Distance and item charges are each rounded to the nearest rupee, so the lines shown always add up to the total.
Quote make_quote(const Tariff& t, int64_t distance_m, int64_t quantity_hundredths);
// The same quote held to a price the customer was already promised.
Quote capped(Quote q, int64_t ceiling_paise);
int64_t commission_paise(int64_t total_paise, int bps);

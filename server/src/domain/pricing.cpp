#include "domain/pricing.hpp"

#include <stdexcept>

namespace {
// Nearest rupee, halves up, for value/scale paise.
int64_t rupees(int64_t value, int64_t scale) { return (value + scale * 50) / (scale * 100) * 100; }
}  // namespace

Quote make_quote(const Tariff& t, int64_t distance_m, int64_t qty) {
    if (t.base_paise < 0 || t.per_km_paise < 0 || t.item_price_paise < 0 || distance_m < 0 || distance_m > 1000000 || qty < 0 || qty > 1000000)
        throw std::invalid_argument("pricing input out of range");
    Quote q;
    q.distance_m = distance_m;
    q.base_paise = t.base_paise;
    q.distance_paise = rupees(t.per_km_paise * distance_m, 1000);
    q.items_paise = rupees(t.item_price_paise * qty, 100);
    q.total_paise = q.base_paise + q.distance_paise + q.items_paise;
    return q;
}

Quote capped(Quote q, int64_t ceiling) {
    if (q.total_paise > ceiling) {
        q.discount_paise = q.total_paise - ceiling;
        q.total_paise = ceiling;
    }
    return q;
}
int64_t commission_paise(int64_t total, int bps) { return total * bps / 10000; }

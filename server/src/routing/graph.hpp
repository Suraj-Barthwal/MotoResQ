// Road network and A* search.
#pragma once
#include <cstdint>
#include <string>
#include <vector>

struct Pt {
    double lat, lng;
    Pt() : lat(0), lng(0) {}
    Pt(double a, double b) : lat(a), lng(b) {}
};

double haversine_m(Pt a, Pt b);
double bearing_deg(Pt a, Pt b);

struct Step {
    std::string turn;  // start, left, right, straight, arrive
    std::string road;  // may be empty for unnamed roads
    double meters;
};

struct Route {
    bool ok = false;
    std::vector<Pt> pts;
    std::vector<double> secs;    // cumulative travel time at each point
    std::vector<double> metres;  // cumulative distance at each point
    std::vector<Step> steps;
    int explored = 0;            // nodes the search expanded
    double search_ms = 0;
    double via_s = 0;            // time at which the pickup stop is reached (0 = none)

    double total_s() const { return secs.empty() ? 0 : secs.back(); }
    double total_m() const { return metres.empty() ? 0 : metres.back(); }
    void append(const Route& next);
    // Position, heading and distance left after `t` seconds of driving.
    Pt at(double t, double* heading = nullptr, double* metres_left = nullptr) const;
    // Projects a GPS fix on the route ahead of `from_s`. Returns metres off the route.
    double project(Pt p, double from_s, double to_s, double* at_s) const;
};

struct Place {
    std::string name;
    Pt pos;
};

class RoadGraph {
public:
    bool load(const std::string& path, std::string& err);
    size_t node_count() const { return nodes_.size(); }
    size_t edge_count() const { return to_.size(); }
    bool covers(Pt p) const;
    Pt min_corner() const { return lo_; }
    Pt max_corner() const { return hi_; }

    // speed_factor > 1 for vehicles with sirens. `trace` receives expanded nodes in order.
    // With use_heuristic=false this is plain Dijkstra, which the route lab uses for comparison.
    Route route(Pt from, Pt to, double speed_factor = 1.0, bool use_heuristic = true,
                std::vector<Pt>* trace = nullptr) const;

    Pt snap(Pt p) const;
    std::string nearest_road(Pt p) const;
    std::vector<Place> search_roads(const std::string& q, size_t limit) const;

private:
    int nearest_node(Pt p) const;
    size_t cell(Pt p) const;

    std::vector<Pt> nodes_;
    // Outgoing edges in compressed sparse row form.
    std::vector<uint32_t> first_, to_;
    std::vector<float> len_, time_;
    std::vector<uint16_t> name_;
    std::vector<std::string> names_;
    std::vector<Pt> name_pos_;
    Pt lo_, hi_;
    // Uniform grid for nearest-node lookups.
    int rows_ = 0, cols_ = 0;
    std::vector<uint32_t> cell_first_, cell_nodes_;
};

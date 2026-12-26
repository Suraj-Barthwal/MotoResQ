// A served city: its road graph and named places. Adding one means adding two files and a row in public.cities.
#pragma once
#include <memory>
#include <string>
#include <vector>

#include "routing/graph.hpp"

struct NamedPlace {
    std::string name, kind;  // kind: road, area, hospital, ...
    Pt pos;
};

class City {
public:
    std::string id;
    RoadGraph graph;

    static std::unique_ptr<City> load(const std::string& dir, const std::string& id, std::string& err);
    // Best matches first: how well the name matches, then how close it is to `near`.
    std::vector<NamedPlace> search(const std::string& text, const Pt* near, size_t limit) const;
    // Words a helper would use, such as "Near Clock Tower, Rajpur Road".
    std::string describe(Pt p) const;

private:
    std::vector<NamedPlace> places_;
};

class Cities {
public:
    // Loads every <id>.graph in the folder. Throws when there are none or one is damaged.
    void load(const std::string& dir);
    const City* at(Pt p) const;  // null outside every served city
    size_t size() const { return all_.size(); }

private:
    std::vector<std::unique_ptr<City>> all_;
};

std::string encode_polyline(const std::vector<Pt>& pts);  // Google's format, 5 decimals

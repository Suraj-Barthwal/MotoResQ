#include "validate.hpp"

#include <chrono>
#include <cmath>
#include <set>

namespace {
bool hex(char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); }
bool digit(char c) { return c >= '0' && c <= '9'; }
size_t characters(const std::string& s) {
    size_t n = 0;
    for (unsigned char c : s) n += (c & 0xC0) != 0x80;
    return n;
}
}  // namespace

bool is_uuid(const std::string& s) {
    if (s.size() != 36) return false;
    for (size_t i = 0; i < 36; i++) {
        bool dash = i == 8 || i == 13 || i == 18 || i == 23;
        if (dash ? s[i] != '-' : !hex(s[i])) return false;
    }
    return true;
}

bool is_phone(const std::string& s) {
    if (s.size() < 9 || s.size() > 16 || s[0] != '+' || s[1] < '1' || s[1] > '9') return false;
    for (size_t i = 1; i < s.size(); i++) if (!digit(s[i])) return false;
    return true;
}

bool is_email(const std::string& s) {
    size_t at = s.find('@');
    if (s.size() > 254 || at == std::string::npos || at == 0 || s.find('@', at + 1) != std::string::npos) return false;
    size_t dot = s.rfind('.');
    if (dot == std::string::npos || dot < at + 2 || dot + 2 > s.size() - 1) return false;
    for (unsigned char c : s) if (c <= ' ' || c == 127 || c == '<' || c == '>' || c == ',') return false;
    return true;
}

bool is_utf8(const std::string& s) {
    for (size_t i = 0; i < s.size();) {
        unsigned char c = s[i];
        size_t n = c < 0x80 ? 1 : c >= 0xC2 && c <= 0xDF ? 2 : (c & 0xF0) == 0xE0 ? 3 : c >= 0xF0 && c <= 0xF4 ? 4 : 0;
        if (!n || i + n > s.size() || c == 0) return false;
        for (size_t k = 1; k < n; k++) if ((static_cast<unsigned char>(s[i + k]) & 0xC0) != 0x80) return false;
        if (n > 2) {
            unsigned char d = s[i + 1];
            if ((c == 0xE0 && d < 0xA0) || (c == 0xED && d > 0x9F) || (c == 0xF0 && d < 0x90) || (c == 0xF4 && d > 0x8F)) return false;
        }
        i += n;
    }
    return true;
}

bool is_time(const std::string& s) {
    const std::string form = "0000-00-00T00:00:00";
    if (s.size() < 20 || s.size() > 35) return false;
    for (size_t i = 0; i < form.size(); i++) if (form[i] == '0' ? !digit(s[i]) : s[i] != form[i]) return false;
    auto n = [&](size_t at, size_t len) { return std::stoi(s.substr(at, len)); };
    std::chrono::year_month_day d{std::chrono::year(n(0, 4)), std::chrono::month(n(5, 2)), std::chrono::day(n(8, 2))};
    if (!d.ok() || n(0, 4) < 2000 || n(11, 2) > 23 || n(14, 2) > 59 || n(17, 2) > 59) return false;
    size_t i = 19;
    if (s[i] == '.') {
        size_t first = ++i;
        while (i < s.size() && digit(s[i])) i++;
        if (i == first) return false;
    }
    if (s.substr(i) == "Z") return true;
    return s.size() == i + 6 && (s[i] == '+' || s[i] == '-') && digit(s[i + 1]) && digit(s[i + 2]) && s[i + 3] == ':' && digit(s[i + 4]) && digit(s[i + 5])
        && n(i + 1, 2) <= 14 && n(i + 4, 2) <= 59;
}

bool is_hours(const Json::Value& v) {
    if (!v.isObject()) return false;
    auto clock = [](const Json::Value& x) {
        if (!x.isString()) return false;
        const std::string s = x.asString();
        return s.size() == 5 && digit(s[0]) && digit(s[1]) && s[2] == ':' && digit(s[3]) && digit(s[4]) && s.substr(0, 2) <= "23" && s[3] <= '5';
    };
    bool any = v.empty();
    for (const auto& day : v.getMemberNames()) {
        const std::string days = "mon tue wed thu fri sat sun";
        const auto& list = v[day];
        if (day.size() != 3 || days.find(day) % 4 != 0 || !list.isArray() || list.size() > 1) return false;
        for (const auto& r : list) {
            if (!r.isArray() || r.size() != 2 || !clock(r[0]) || !clock(r[1])) return false;
            any = true;
        }
    }
    return any;  // closed all week is a mistake: that is what "offline" is for
}

std::string trim(const std::string& s) {
    size_t a = s.find_first_not_of(" \t\r\n"), b = s.find_last_not_of(" \t\r\n");
    return a == std::string::npos ? "" : s.substr(a, b - a + 1);
}

std::string Fields::text(const char* k, size_t min, size_t max) {
    if (!has(k) || !body_[k].isString()) {
        if (min > 0 || has(k)) fail(k, "is required");
        return "";
    }
    std::string v = trim(body_[k].asString());
    if (!is_utf8(v)) fail(k, "contains invalid characters");
    else if (characters(v) < min) fail(k, min == 1 ? "is required" : "must be at least " + std::to_string(min) + " characters");
    else if (characters(v) > max) fail(k, "must be at most " + std::to_string(max) + " characters");
    return v;
}

std::optional<std::string> Fields::opt_text(const char* k, size_t min, size_t max) {
    if (!has(k)) return std::nullopt;
    return text(k, min, max);
}

std::string Fields::choice(const char* k, std::initializer_list<const char*> allowed) {
    std::string v = has(k) && body_[k].isString() ? body_[k].asString() : "";
    for (auto a : allowed) if (v == a) return v;
    fail(k, "is not one of the allowed options");
    return "";
}

std::optional<std::string> Fields::phone(const char* k) {
    if (!has(k)) return std::nullopt;
    std::string out;
    for (char c : text(k, 0, 24)) if (c != ' ' && c != '-') out += c;
    if (out.empty()) return std::nullopt;
    if (!is_phone(out)) fail(k, "must include the country code, like +91 98765 43210");
    return out;
}

std::string Fields::email(const char* k) {
    std::string v = text(k, 3, 254);
    for (char& c : v) if (c >= 'A' && c <= 'Z') c += 32;
    if (!is_email(v)) fail(k, "is not a valid email address");
    return v;
}

std::optional<std::string> Fields::plate(const char* k) {
    if (!has(k)) return std::nullopt;
    std::string out;
    bool ok = true;
    for (char c : text(k, 0, 20)) {
        if (c == ' ' || c == '-') continue;
        if (c >= 'a' && c <= 'z') c -= 32;
        ok = ok && (digit(c) || (c >= 'A' && c <= 'Z'));
        out += c;
    }
    if (out.empty()) return std::nullopt;
    if (!ok || out.size() < 4 || out.size() > 12) fail(k, "is not a valid number plate");
    return out;
}

double Fields::number(const char* k, double min, double max) {
    if (!has(k) || !body_[k].isNumeric() || body_[k].isBool()) { fail(k, "must be a number"); return min; }
    double v = body_[k].asDouble();
    if (!std::isfinite(v) || v < min || v > max) { fail(k, "is out of range"); return min; }
    return v;
}

bool Fields::boolean(const char* k) {
    if (!has(k) || !body_[k].isBool()) { fail(k, "must be true or false"); return false; }
    return body_[k].asBool();
}

Json::Value Fields::ids(const char* k, size_t min, size_t max) {
    Json::Value out(Json::arrayValue);
    std::set<std::string> seen;
    if (!has(k) || !body_[k].isArray() || body_[k].size() < min || body_[k].size() > max) {
        fail(k, "choose at least " + std::to_string(min));
        return out;
    }
    for (auto& v : body_[k]) {
        std::string s = v.isString() ? v.asString() : "";
        bool ok = !s.empty() && s.size() <= 41;
        for (char c : s) ok = ok && ((c >= 'a' && c <= 'z') || digit(c) || c == '_');
        if (!ok) { fail(k, "contains an unknown option"); return out; }
        if (seen.insert(s).second) out.append(s);
    }
    return out;
}

void Fields::done() const {
    if (!errors_.empty()) throw ApiError(422, "invalid_fields", "Please check the highlighted fields.", errors_);
}

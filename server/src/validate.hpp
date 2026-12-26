// Request validation. Collects every field problem, then reports them together.
#pragma once
#include <json/json.h>

#include <initializer_list>
#include <optional>
#include <stdexcept>
#include <string>

struct ApiError : std::runtime_error {
    int status;
    std::string code;
    Json::Value fields;
    ApiError(int s, std::string c, const std::string& message, Json::Value f = Json::nullValue)
        : std::runtime_error(message), status(s), code(std::move(c)), fields(std::move(f)) {}
};

bool is_uuid(const std::string& s);
bool is_phone(const std::string& s);   // E.164
bool is_email(const std::string& s);
bool is_utf8(const std::string& s);
bool is_time(const std::string& s);    // RFC 3339, such as 2026-01-31T09:30:00.123Z
// Opening hours: {} is always open, otherwise day (mon to sun) to one ["09:00", "21:00"] range in a list, or an empty list.
bool is_hours(const Json::Value& v);
std::string trim(const std::string& s);

class Fields {
public:
    explicit Fields(const Json::Value& body) : body_(body) {}
    bool has(const char* k) const { return body_.isObject() && body_.isMember(k) && !body_[k].isNull(); }
    // Trimmed text whose length, in characters, is within [min, max].
    std::string text(const char* k, size_t min, size_t max);
    std::optional<std::string> opt_text(const char* k, size_t min, size_t max);
    std::string choice(const char* k, std::initializer_list<const char*> allowed);
    std::optional<std::string> phone(const char* k);
    std::string email(const char* k);
    std::optional<std::string> plate(const char* k);
    double number(const char* k, double min, double max);
    bool boolean(const char* k);
    Json::Value ids(const char* k, size_t min, size_t max);  // distinct catalogue ids
    void fail(const char* k, const std::string& why) { errors_[k] = why; }
    void done() const;  // throws 422 when anything failed

private:
    const Json::Value& body_;
    Json::Value errors_{Json::objectValue};
};

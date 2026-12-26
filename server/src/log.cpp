#include "log.hpp"

#include <trantor/utils/Date.h>

#include <cstdio>
#include <mutex>

std::string to_line(const Json::Value& v) {
    Json::StreamWriterBuilder b;
    b["indentation"] = "";
    b["emitUTF8"] = true;
    return Json::writeString(b, v);
}

void log_event(const char* level, const std::string& msg, Json::Value f) {
    f["ts"] = trantor::Date::now().toCustomFormattedString("%Y-%m-%dT%H:%M:%S", true) + "Z";
    f["level"] = level;
    f["msg"] = msg;
    std::string line = to_line(f) + "\n";
    static std::mutex m;
    std::lock_guard<std::mutex> lock(m);
    fwrite(line.data(), 1, line.size(), stdout);
    fflush(stdout);
}

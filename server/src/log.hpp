// One JSON object per line on stdout.
#pragma once
#include <json/json.h>

#include <string>

void log_event(const char* level, const std::string& msg, Json::Value fields = Json::objectValue);
std::string to_line(const Json::Value& v);

// Private files in Supabase Storage.
#pragma once
#include "api/app.hpp"

namespace api {
// Returns the path after checking that this user uploaded it to their own folder of the bucket. Throws 422 otherwise.
Task<std::string> own_photo(std::string path, std::string user, std::string bucket);
// A link that works for ten minutes, or null when there is no file.
Task<Json::Value> signed_link(std::string bucket, std::string path);
}  // namespace api

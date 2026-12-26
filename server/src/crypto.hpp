#pragma once
#include <string>

std::string random_token(size_t bytes = 32);     // URL-safe base64, from the OS random source
std::string sha256_hex(const std::string& text);
std::string hmac_sha256_hex(const std::string& key, const std::string& text);
bool same_text(const std::string& a, const std::string& b);  // takes equally long wherever they differ
std::string random_pick(const std::string& alphabet, size_t n);  // unbiased; alphabet up to 256 characters

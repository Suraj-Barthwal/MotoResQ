// Token buckets kept in memory. Correct because the service runs as a single instance.
#pragma once
#include <algorithm>
#include <chrono>
#include <mutex>
#include <string>
#include <unordered_map>

class TokenBuckets {
public:
    using Clock = std::chrono::steady_clock;
    TokenBuckets(double per_minute, double burst) : rate_(per_minute / 60), burst_(burst) {}
    bool allow(const std::string& key, Clock::time_point now = Clock::now()) {
        std::lock_guard<std::mutex> lock(m_);
        if (buckets_.size() > 50000) sweep(now);
        auto [it, fresh] = buckets_.try_emplace(key, Bucket{burst_, now});
        Bucket& b = it->second;
        b.tokens = std::min(burst_, b.tokens + rate_ * std::chrono::duration<double>(now - b.at).count());
        b.at = now;
        if (b.tokens < 1) return false;
        b.tokens -= 1;
        return true;
    }

private:
    struct Bucket { double tokens; Clock::time_point at; };
    void sweep(Clock::time_point now) {
        for (auto it = buckets_.begin(); it != buckets_.end();)
            it = std::chrono::duration<double>(now - it->second.at).count() * rate_ >= burst_ ? buckets_.erase(it) : std::next(it);
    }
    double rate_, burst_;
    std::mutex m_;
    std::unordered_map<std::string, Bucket> buckets_;
};

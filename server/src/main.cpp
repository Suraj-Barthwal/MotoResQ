#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>
#endif

#include <drogon/drogon.h>

#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "api/app.hpp"

namespace {
// Leaves without running static destructors. The framework's can wait forever on threads that have already
// ended, and a server that hangs on the way out stops the host from replacing it.
[[noreturn]] void leave(int code) {
    fflush(stdout);
    fflush(stderr);
    std::_Exit(code);
}

// The framework hangs when it cannot bind, so find out first.
bool port_is_free(uint16_t port) {
    auto s = ::socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in a;
    memset(&a, 0, sizeof a);
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_ANY);
    a.sin_port = htons(port);
    int on = 1;
#ifdef _WIN32
    ::setsockopt(s, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, reinterpret_cast<const char*>(&on), sizeof on);
    bool ok = s != INVALID_SOCKET && ::bind(s, reinterpret_cast<sockaddr*>(&a), sizeof a) == 0;
    ::closesocket(s);
#else
    ::setsockopt(s, SOL_SOCKET, SO_REUSEADDR, &on, sizeof on);
    bool ok = s >= 0 && ::bind(s, reinterpret_cast<sockaddr*>(&a), sizeof a) == 0;
    if (s >= 0) ::close(s);
#endif
    return ok;
}
}  // namespace

int main() {
    try {
#ifdef _WIN32
        WSADATA data;
        WSAStartup(MAKEWORD(2, 2), &data);
#endif
        Config c = Config::from_environment();
        if (!port_is_free(c.port)) {
            fprintf(stderr, "Port %d is not available. Another program or a Windows port reservation is using it; set PORT to a different one.\n", c.port);
            leave(1);
        }
        api::load_cities(c.data_dir);
        api::setup(c);
        auto stop = [] {
            log_event("info", "stopping");
            // Give requests in flight a moment to finish; all durable state is already in Postgres.
            drogon::app().getLoop()->runAfter(1.0, [] { drogon::app().quit(); });
        };
        drogon::app().setTermSignalHandler(stop).setIntSignalHandler(stop);
        Json::Value f;
        f["port"] = c.port;
        f["env"] = c.env;
        log_event("info", "starting", f);
        drogon::app().run();
        log_event("info", "stopped");
        leave(0);
    } catch (const std::exception& e) {
        fprintf(stderr, "%s\n", e.what());
        leave(1);
    }
}

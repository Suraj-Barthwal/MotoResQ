cmake_minimum_required(VERSION 3.24)
project(motoresq_server LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
option(BUILD_TESTS "Build unit tests" ON)

find_package(Drogon CONFIG REQUIRED)
find_package(jwt-cpp CONFIG REQUIRED)
find_package(OpenSSL REQUIRED)

add_library(motoresq STATIC
  src/config.cpp src/crypto.cpp src/log.cpp src/validate.cpp src/auth/jwt.cpp src/api/app.cpp src/api/public.cpp
  src/api/me.cpp src/api/provider.cpp src/api/admin.cpp src/routing/graph.cpp src/routing/city.cpp
  src/api/geo.cpp src/domain/pricing.cpp src/domain/matching.cpp src/domain/trip.cpp src/domain/progress.cpp
  src/api/search.cpp src/api/trips.cpp src/api/dispatch.cpp src/api/driver.cpp
  src/api/live.cpp src/api/talk.cpp src/api/simulator.cpp
  src/api/payments.cpp src/api/desk.cpp src/api/operations.cpp src/payments/stripe.cpp
  src/api/notify.cpp src/api/demo_site.cpp src/notify/webpush.cpp src/notify/channels.cpp)
target_include_directories(motoresq PUBLIC src)
target_link_libraries(motoresq PUBLIC Drogon::Drogon jwt-cpp::jwt-cpp OpenSSL::SSL OpenSSL::Crypto)
if(MSVC)
  target_compile_options(motoresq PUBLIC /W4 /utf-8 /permissive- /external:anglebrackets /external:W0)
  target_compile_definitions(motoresq PUBLIC NOMINMAX WIN32_LEAN_AND_MEAN)
else()
  target_compile_options(motoresq PUBLIC -Wall -Wextra)
endif()

add_executable(motoresq_server src/main.cpp)
target_link_libraries(motoresq_server PRIVATE motoresq)

if(BUILD_TESTS)
  enable_testing()
  find_package(doctest CONFIG REQUIRED)
  add_executable(unit_tests tests/main.cpp tests/test_validate.cpp tests/test_jwt.cpp tests/test_graph.cpp tests/test_domain.cpp tests/test_trip.cpp tests/test_progress.cpp tests/test_payments.cpp tests/test_push.cpp)
  target_link_libraries(unit_tests PRIVATE motoresq doctest::doctest)
  target_compile_definitions(unit_tests PRIVATE GRAPH_FILE="${CMAKE_SOURCE_DIR}/data/dehradun.graph" DATA_DIR="${CMAKE_SOURCE_DIR}/data")
  add_test(NAME unit COMMAND unit_tests)
endif()

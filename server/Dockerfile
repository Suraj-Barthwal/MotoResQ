# syntax=docker/dockerfile:1
# Build from the server folder: docker build -t motoresq-server server
FROM debian:trixie-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential cmake ninja-build git curl ca-certificates zip unzip tar pkg-config bison flex autoconf autoconf-archive automake libtool python3 linux-libc-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY vcpkg.json ./
# The libraries, in a layer of their own: they are built again only when vcpkg.json changes.
ENV VCPKG_ROOT=/opt/vcpkg VCPKG_DISABLE_METRICS=1
RUN git init -q "$VCPKG_ROOT" && cd "$VCPKG_ROOT" \
    && git fetch -q --depth 1 https://github.com/microsoft/vcpkg.git "$(sed -n 's/.*"builtin-baseline": *"\([0-9a-f]*\)".*/\1/p' /src/vcpkg.json)" && git checkout -q FETCH_HEAD \
    && ./bootstrap-vcpkg.sh -disableMetrics \
    && ./vcpkg install --x-manifest-root=/src --x-install-root=/src/build/vcpkg_installed --x-feature=tests --triplet x64-linux-release --host-triplet x64-linux-release --clean-after-build
COPY CMakeLists.txt CMakePresets.json ./
COPY src src
COPY tests tests
COPY data data
RUN cmake --preset linux && cmake --build --preset linux && ctest --preset linux && strip build/motoresq_server

FROM debian:trixie-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* \
    && useradd --system --no-create-home --uid 10001 app
WORKDIR /app
COPY --from=build /src/build/motoresq_server ./
COPY --from=build /src/data ./data
ENV APP_ENV=production DATA_DIR=/app/data TRUST_PROXY=true
USER app
EXPOSE 8787
# Exec form, so SIGTERM reaches the server itself.
CMD ["./motoresq_server"]

# The public demo: the same server with the pretend card company beside it. Refuses to run on a real database.
# docker build --target demo --build-context tools=tools -t motoresq-demo server
FROM runtime AS demo
USER root
RUN apt-get update && apt-get install -y --no-install-recommends nodejs && rm -rf /var/lib/apt/lists/*
COPY --from=tools stripe-local.mjs ./
USER app
ENV APP_ENV=demo DEMO_MODE=true STRIPE_SECRET_KEY=sk_test_local_stand_in STRIPE_API_BASE=http://127.0.0.1:12111
# PORT comes from the host at run time. The webhook secret is made anew each time, as both sides live in here.
CMD ["sh", "-c", "export STRIPE_WEBHOOK_SECRET=whsec_$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \\n'); STRIPE_LOCAL_SECRET=$STRIPE_WEBHOOK_SECRET STRIPE_LOCAL_HOOK=http://127.0.0.1:${PORT:-8787}/v1/webhooks/stripe STRIPE_LOCAL_PUBLIC=$PUBLIC_URL/demo-pay node stripe-local.mjs & exec ./motoresq_server"]

# Last, so that a plain build makes the production server.
FROM runtime AS server

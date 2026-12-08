# Build once, run small: the release binary is the whole runtime image.
FROM rust:1-bookworm AS build
WORKDIR /src

# Dependencies first, so a source-only change never recompiles the crate graph.
COPY Cargo.toml ./
RUN mkdir src && echo 'fn main() {}' > src/main.rs \
    && cargo build --release \
    && rm -rf src

COPY src ./src
RUN touch src/main.rs && cargo build --release

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /src/target/release/streamer /usr/local/bin/streamer

# PORT is set by the platform; ORIGIN_BASE points at the catalogue API's Space.
ENV PORT=7860 \
    STREAMER_CACHE_DIR=/data/cache
EXPOSE 7860
CMD ["streamer"]

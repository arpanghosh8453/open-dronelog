FROM rust:1.89-bookworm AS server
RUN apt-get update && apt-get install -y --no-install-recommends cmake pkg-config libssl-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY src-tauri/ src-tauri/
COPY viewer/server/ viewer/server/
WORKDIR /build/viewer/server
# Same dependency versions as the main app.
RUN cp ../../src-tauri/Cargo.lock Cargo.lock && cargo build --release

FROM node:22.23.4-bookworm-slim AS frontend
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.node.json postcss.config.js tailwind.config.js ./
COPY src/ src/
COPY public/ public/
COPY viewer/ viewer/
RUN npx tsc -p viewer/tsconfig.json && npx vite build --config viewer/vite.config.ts

FROM debian:bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=server /build/viewer/server/target/release/open-dronelog-viewer ./
COPY --from=frontend /build/viewer/dist ./dist
USER nobody
EXPOSE 8080
CMD ["/app/open-dronelog-viewer"]

FROM runtime AS smoke
USER root
RUN apt-get update && apt-get install -y --no-install-recommends curl jq
COPY viewer/smoke/ /smoke/
USER nobody
RUN sh /smoke/test.sh /app/open-dronelog-viewer /smoke/flight.csv && touch /tmp/smoke-passed

FROM runtime
# Makes the build depend on the smoke test.
COPY --from=smoke /tmp/smoke-passed /tmp/

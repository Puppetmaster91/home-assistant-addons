# Trin 1: byg Proton Bridge fra Protons officielle kildekode (uden grafisk brugerflade)
FROM golang:1.26-bookworm AS build
ARG BRIDGE_VERSION=v3.27.2
ENV DEBIAN_FRONTEND=noninteractive GOTOOLCHAIN=auto
RUN apt-get update && apt-get install -y --no-install-recommends \
      git make gcc libc6-dev libsecret-1-dev libfido2-dev libcbor-dev libssl-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git clone --depth 1 --branch "$BRIDGE_VERSION" https://github.com/ProtonMail/proton-bridge.git . \
    && make build-nogui \
    && install -m 0755 bridge /bridge

# Trin 2: det færdige image
FROM debian:bookworm-slim
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates pass gnupg socat tmux ttyd jq procps libsecret-1-0 libfido2-1 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /bridge /usr/local/bin/bridge
COPY run.sh /run.sh
RUN chmod +x /run.sh
ENV HOME=/data TZ=Europe/Copenhagen
CMD ["/run.sh"]
LABEL io.hass.type="app" io.hass.version="1.0.0"

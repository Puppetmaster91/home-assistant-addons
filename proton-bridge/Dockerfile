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
      ca-certificates pass gnupg socat tmux curl jq procps libsecret-1-0 libfido2-1 \
    && rm -rf /var/lib/apt/lists/*
# ttyd (kommandolinjen i browseren) findes ikke i Debian bookworm; hent den statiske udgave
ARG TTYD_VERSION=1.7.7
RUN case "$(uname -m)" in \
      x86_64) a=x86_64; sum=8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55 ;; \
      aarch64) a=aarch64; sum=b38acadd89d1d396a0f5649aa52c539edbad07f4bc7348b27b4f4b7219dd4165 ;; \
      *) echo "Arkitekturen understøttes ikke" >&2; exit 1 ;; \
    esac \
    && curl -fsSL -o /usr/local/bin/ttyd "https://github.com/tsl0922/ttyd/releases/download/${TTYD_VERSION}/ttyd.$a" \
    && echo "$sum  /usr/local/bin/ttyd" | sha256sum -c - \
    && chmod +x /usr/local/bin/ttyd
COPY --from=build /bridge /usr/local/bin/bridge
COPY run.sh /run.sh
RUN chmod +x /run.sh
ENV HOME=/data TZ=Europe/Copenhagen
CMD ["/run.sh"]
LABEL io.hass.type="app" io.hass.version="1.0.1"

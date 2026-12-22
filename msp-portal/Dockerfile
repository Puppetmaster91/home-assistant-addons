# Trin 1: byg node-moduler (better-sqlite3 kompileres og kræver python3, make og g++)
FROM node:22-bookworm-slim AS deps
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY app/package.json app/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# Trin 2: det færdige image uden byggeværktøjer
FROM node:22-bookworm-slim
ENV DEBIAN_FRONTEND=noninteractive
# LibreOffice viser Visio-tegninger (.vsdx) som PDF. Gør imaget ca. 500 MB større.
ARG WITH_LIBREOFFICE=true
RUN if [ "$WITH_LIBREOFFICE" = "true" ]; then \
      apt-get update && apt-get install -y --no-install-recommends libreoffice-draw-nogui fonts-dejavu-core && rm -rf /var/lib/apt/lists/*; \
    fi
# mtr og ping til internetmålingen mod kundernes gateways
RUN apt-get update && apt-get install -y --no-install-recommends mtr-tiny iputils-ping && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY app/package.json ./
COPY app/src ./src
COPY app/views ./views
COPY app/public ./public
COPY app/probe ./probe
COPY ha-start.js ./
ENV NODE_ENV=production DATA_DIR=/data PORT=8742 TZ=Europe/Copenhagen
EXPOSE 8742
CMD ["node", "ha-start.js"]
LABEL io.hass.type="app" io.hass.version="0.69.2"

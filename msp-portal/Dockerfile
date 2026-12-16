FROM node:22-bookworm-slim
# LibreOffice viser Visio-tegninger (.vsdx) som PDF. Gør buildet ca. 500 MB større.
# Sæt til false, hvis du ikke har brug for Visio-visning.
ARG WITH_LIBREOFFICE=true
RUN if [ "$WITH_LIBREOFFICE" = "true" ]; then \
      apt-get update && apt-get install -y --no-install-recommends libreoffice-draw-nogui fonts-dejavu-core && rm -rf /var/lib/apt/lists/*; \
    fi
WORKDIR /app
COPY app/package.json app/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY app/src ./src
COPY app/views ./views
COPY app/public ./public
COPY ha-start.js ./
ENV NODE_ENV=production DATA_DIR=/data PORT=8742 TZ=Europe/Copenhagen
EXPOSE 8742
CMD ["node", "ha-start.js"]
LABEL io.hass.type="app" io.hass.version="0.1.0"

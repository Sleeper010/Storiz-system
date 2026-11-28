FROM node:22-bookworm-slim

# Chromium runs WhatsApp Web for OpenWA; zstd is required by OpenWA's session storage.
RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium zstd ca-certificates fonts-liberation fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    PUPPETEER_SKIP_DOWNLOAD=1 \
    CHROME_PATH=/usr/bin/chromium \
    DATA_DIR=/app/data \
    PORT=3100

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public

VOLUME /app/data
EXPOSE 3100
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]

# syntax=docker/dockerfile:1
# LibrePub: web studio + API + OCR workers in one image.
#   docker build -t librepub .
#   docker run --rm -p 8080:8080 librepub
# See docker-compose.yml for a hardened setup (read-only root, tmpfs, limits).

FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY assets assets
COPY packages packages
COPY apps apps
# The public URL goes into canonical links, hreflang, the sitemap and OG tags.
ARG SITE_URL=https://librepub.org
ENV SITE_URL=$SITE_URL
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim
# Tesseract with Turkish and English models; nothing else is installed.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-tur tesseract-ocr-eng \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    LIBREPUB_HOST=0.0.0.0 \
    LIBREPUB_PORT=8080 \
    LIBREPUB_WEB_ROOT=/app/apps/web/dist \
    LIBREPUB_TMP_DIR=/tmp/librepub \
    LIBREPUB_TESSERACT=/usr/bin/tesseract
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages/core/package.json packages/core/package.json
COPY --from=build /app/packages/core/dist packages/core/dist
COPY --from=build /app/packages/server/package.json packages/server/package.json
COPY --from=build /app/packages/server/dist packages/server/dist
COPY --from=build /app/apps/web/dist apps/web/dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "packages/server/dist/main.js"]

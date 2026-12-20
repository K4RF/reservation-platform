# The JS bundle is platform-independent. Build on the build host, not under CPU emulation.
FROM --platform=$BUILDPLATFORM node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df AS build
WORKDIR /build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --global pnpm@11.19.0 \
    && pnpm install --frozen-lockfile
COPY index.html tsconfig*.json vite.config.ts ./
COPY scripts/local-demo-photos.ts scripts/local-demo-photos.ts
COPY src/ src/
# Only public build inputs; API and OAuth use the same HTTPS ingress.
ARG PUBLIC_ORIGIN
ARG CATALOG_CURRENCY=""
RUN node -e 'const u = new URL(process.env.PUBLIC_ORIGIN); if (u.protocol !== "https:" || u.origin !== process.env.PUBLIC_ORIGIN || !["", "KRW"].includes(process.env.CATALOG_CURRENCY)) process.exit(1)' \
    && VITE_API_BASE_URL=/api/v1 VITE_OAUTH2_BACKEND_URL="$PUBLIC_ORIGIN" \
       VITE_CATALOG_CURRENCY="$CATALOG_CURRENCY" VITE_DEMO_CATALOG_PHOTOS=false pnpm build

FROM nginx:stable-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce
ARG REVISION
ARG PUBLIC_ORIGIN
ARG CATALOG_CURRENCY=""
ARG TARGETARCH
LABEL org.opencontainers.image.source="https://github.com/K4RF/reservation-platform" \
    org.opencontainers.image.revision="$REVISION" \
    io.reservation.public-origin="$PUBLIC_ORIGIN" \
    io.reservation.catalog-currency="$CATALOG_CURRENCY"
# The signed Alpine 3.24 repositories currently publish different revisions per arch.
# ARM64 is a rehearsal candidate only until its remaining High findings are fixed.
RUN case "$TARGETARCH" in \
      amd64) version=1.37.0-r35 ;; \
      arm64) version=1.37.0-r32 ;; \
      *) exit 1 ;; \
    esac \
    && apk add --no-cache --upgrade "busybox=$version" "busybox-binsh=$version" "ssl_client=$version"
COPY nginx.conf /etc/nginx/reservation.conf
COPY --from=build /build/dist/ /srv/reservation/
USER 101:101
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
ENTRYPOINT ["nginx", "-c", "/etc/nginx/reservation.conf", "-g", "daemon off;"]

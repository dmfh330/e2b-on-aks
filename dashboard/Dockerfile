# E2B on AKS Dashboard image. terraform/dashboard builds it in ACR with `az acr build`.
# All runtime config comes from Container App env vars / secrets; no .env is baked into the image.

# Stage 1: install dependencies and build
FROM docker.io/oven/bun:1.5.0-alpine AS builder

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
RUN rm -f .env .env.*

ENV NODE_ENV="production" \
    NEXT_TELEMETRY_DISABLED="1"
RUN bun run --bun build

# Stage 2: minimal runtime image (Next.js standalone output)
FROM docker.io/oven/bun:1.5.0-alpine AS runner

WORKDIR /app

ENV NODE_ENV="production" \
    NEXT_TELEMETRY_DISABLED="1" \
    HOSTNAME="0.0.0.0" \
    PORT="3000"

COPY --from=builder --chown=bun:bun /app/.next/standalone ./
COPY --from=builder --chown=bun:bun /app/.next/static ./.next/static
COPY --from=builder --chown=bun:bun /app/public ./public

USER bun
EXPOSE 3000

CMD ["bun", "run", "server.js"]

# Runtime dependencies only. This is a clean install rather than a prune of the builder's tree,
# because `bun install --production` skips devDependencies but never removes ones already on disk.
FROM oven/bun:1-slim AS deps

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# Full dependencies, used only to type check.
FROM oven/bun:1-slim AS builder

WORKDIR /app

# Install dependencies first (for layer caching)
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY tsconfig.json ./
COPY src ./src

# Run type check
RUN bunx tsc --noEmit

# Run stage (keep image lightweight)
FROM oven/bun:1-slim AS runner

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
# Taken from the builder rather than the build context, which is what puts that stage into the build
# graph at all: copying src straight from the context leaves `bunx tsc --noEmit` orphaned and the
# type check silently never runs. tsconfig.json ships with the app because Bun reads its `paths` to
# resolve the @/ alias at runtime.
COPY --from=builder /app/tsconfig.json ./
COPY --from=builder /app/src ./src

ENV NODE_ENV=production

CMD ["bun", "run", "src/index.ts"]

# syntax=docker/dockerfile:1

# Alpine (musl) in every stage so native optional deps (sharp's prebuilt libvips)
# are resolved for the same platform they run on.
# Alpine >= 3.23 is required: it ships ffmpeg 8. ffmpeg 6.1 (Alpine 3.22) ignores the MOV
# clean-aperture crop in iPhone clips (different poster framing) and pads VFR Live Photo
# loop clips with duplicated frames.
ARG NODE_IMAGE=node:24.11.1-alpine3.23

# --- Production node_modules only (no vite/svelte-check/typescript etc.) ---
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# --- Build the SvelteKit app (needs dev dependencies) ---
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY src ./src
COPY static ./static
COPY svelte.config.js tsconfig.json vite.config.ts ./
RUN npm run build && find build -name '*.map' -delete

# --- Runtime ---
FROM ${NODE_IMAGE}

# ffmpeg/ffprobe: video posters, durations, dimensions, dates and Live Photo loop clips (libx264).
# perl: required by exiftool-vendored on Linux.
RUN apk add --no-cache ffmpeg perl

WORKDIR /app
ENV NODE_ENV=production

# package.json is needed at runtime for "type": "module"
COPY package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/build ./build

EXPOSE 3000

# Runtime settings come from .env.docker via env_file in docker-compose.yml (not baked into the image)
CMD ["node", "/app/build"]

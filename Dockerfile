FROM node:24.11.1-trixie-slim AS build

RUN apt-get update && apt-get install -y ffmpeg

WORKDIR /app
COPY /package.json .
COPY /package-lock.json .

COPY /src/ ./src
COPY /static/ ./static
COPY /svelte.config.js .
COPY /tsconfig.json .
COPY /vite.config.ts .

RUN npm ci
RUN npm run build && find build .svelte-kit -name '*.map' -delete

EXPOSE 3000

# Runtime settings come from .env.docker via env_file in docker-compose.yml (not baked into the image)
CMD ["node", "/app/build"]
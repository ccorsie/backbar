# Back Bar as a container. Two stages: build the site, then run only the output.
#
#   docker build -f deploy/Dockerfile -t backbar .
#   docker run -d --name backbar -p 3000:3000 --env-file .env backbar
#
# The .env file is copied into the build so the browser-side addresses get
# baked in, and is also read at runtime for the server-side ones.

# --- build stage ---
FROM node:22-bookworm-slim AS build
COPY --from=oven/bun:1.4.4 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app

COPY package.json bun.lock bunfig.toml ./
RUN bun install --frozen-lockfile

COPY . .
ENV NITRO_PRESET=node-server
RUN bun run build

# --- run stage ---
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

COPY --from=build /app/.output ./.output

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/public/health').then(async r=>process.exit(r.ok&&(await r.json()).status==='ok'?0:1)).catch(()=>process.exit(1))"

CMD ["node", ".output/server/index.mjs"]

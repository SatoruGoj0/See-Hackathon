# SEE API. Built from the repository root because it also needs the shared/ folder.
FROM node:22-slim
WORKDIR /app/server
COPY server/package.json server/.npmrc server/package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev --no-audit --no-fund; else npm install --omit=dev --no-audit --no-fund; fi
COPY shared /app/shared
COPY server/migrations ./migrations
COPY server/src ./src
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
USER node
EXPOSE 8787
CMD ["node", "--import", "tsx", "src/index.ts"]

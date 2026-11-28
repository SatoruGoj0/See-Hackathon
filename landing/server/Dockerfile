# SEE API. Built from the landing folder because it also needs shared/.
FROM node:22-slim
WORKDIR /app/server
COPY server/package.json server/package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev --no-audit --no-fund; else npm install --omit=dev --no-audit --no-fund; fi
COPY shared /app/shared
COPY server/src ./src
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
USER node
EXPOSE 8787
CMD ["node", "--import", "tsx", "src/index.ts"]

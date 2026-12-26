FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY packages packages
COPY apps apps
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:22-alpine AS production-deps
WORKDIR /app
COPY --from=build /app/package.json /app/package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN npm ci --omit=dev --no-audit --no-fund -w @agent/api -w @agent/shared

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=production-deps /app ./
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY apps/api/migrations apps/api/migrations
COPY bridge bridge
COPY --from=build /app/apps/web/out apps/web/out
USER node
CMD ["node", "apps/api/dist/server.js"]

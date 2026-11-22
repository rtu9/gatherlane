# TypeScript/React vinext build, deployed as a Node/Nitro workload in Kubernetes.
# Production endpoints require a configured Better Auth session service, PostgreSQL and distributed throttling; absent dependencies fail 503.
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS build
WORKDIR /app
COPY . .
RUN npm ci --ignore-scripts --no-audit --no-fund \
    && npm run build \
    && rm -rf node_modules \
    && npm cache clean --force
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0
# Nitro may retain Node external dependencies (notably pg) at runtime.
# Install only locked production modules instead of assuming all are bundled.
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force
COPY --from=build --chown=node:node /app/.output ./.output
USER node
EXPOSE 3000
CMD ["node",".output/server/index.mjs"]

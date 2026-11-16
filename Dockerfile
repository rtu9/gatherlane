# TypeScript/React vinext build, deployed as a Node/Nitro workload in Kubernetes.
# Prototype endpoints MUST return 503 in production until AV + DB are connected.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json ./
# No lockfile yet because this session cannot reach npm. Generate and commit one
# with vp install in the authorized private Work/Codex environment.
RUN npm install --no-audit --no-fund
COPY . .
RUN npm run build
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0
COPY --from=build --chown=node:node /app/.output ./.output
USER node
EXPOSE 3000
CMD ["node",".output/server/index.mjs"]

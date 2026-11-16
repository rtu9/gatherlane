# Optional Vercel EVE Node service. Not in Flux reconciliation until AV,
# secrets, persistent world and route authentication are validated.
FROM node:24-alpine AS build
WORKDIR /service
COPY agent/package.json ./package.json
RUN npm install --no-audit --no-fund
COPY agent/ ./
RUN ./node_modules/.bin/eve build
FROM node:24-alpine
WORKDIR /service
COPY --from=build --chown=node:node /service ./
USER node
ENV NODE_ENV=production PORT=3100
EXPOSE 3100
CMD ["./node_modules/.bin/eve","start","--host","0.0.0.0"]

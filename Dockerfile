# Local *prototype-only* image, no production authentication or durable state.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY tests ./tests
RUN node --test tests/*.test.mjs
USER node
ENV PORT=3000
CMD ["node","src/server.mjs"]

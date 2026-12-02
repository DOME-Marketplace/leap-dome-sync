FROM node:22-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY src ./src

# DB SQLite e log degli errori: montati come volumi dal compose
RUN mkdir -p data logs && chown -R node:node /app
USER node

EXPOSE 3000

# Debug (--inspect) solo tramite compose.debug.yml
CMD ["node", "src/index.js"]

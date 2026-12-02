FROM node:22-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY src ./src

# SQLite DB and error log: mounted as volumes by compose
RUN mkdir -p data logs && chown -R node:node /app
USER node

EXPOSE 3000

# Debugging (--inspect) only via compose.debug.yml
CMD ["node", "src/index.js"]

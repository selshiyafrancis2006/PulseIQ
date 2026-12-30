FROM node:22-alpine

WORKDIR /app

COPY package*.json ./

RUN npm ci

COPY . .

RUN mkdir -p /data && chown node:node /data

USER node

# Unhealthy when nothing has reached the backend recently.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD ["node", "healthcheck.js"]

CMD ["node", "collector.js"]

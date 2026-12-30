FROM node:22-alpine

RUN apk add --no-cache openssl

WORKDIR /app

COPY backend/package*.json ./

RUN npm ci --omit=dev && npm cache clean --force

COPY backend/ ./

# Metric and alert filter lists shared with the frontend
COPY shared/ /shared/

RUN mkdir -p /data && chown node:node /data

USER node

EXPOSE 5000

CMD ["node", "server.js"]

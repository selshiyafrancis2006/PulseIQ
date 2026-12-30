FROM node:22-alpine

WORKDIR /app

COPY package*.json ./

RUN npm ci

COPY . .

RUN mkdir -p /data && chown node:node /data

USER node

CMD ["node", "collector.js"]

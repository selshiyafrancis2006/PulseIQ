FROM node:22-alpine

RUN apk add --no-cache openssl

WORKDIR /app

COPY backend/package*.json ./

RUN npm install

COPY backend/ ./

COPY shared/ /shared/

COPY docs/ /docs/

# Provide repository paths expected by backend integration tests
COPY agent/ /agent/
RUN ln -s /app /backend

USER node

EXPOSE 5000

CMD ["node", "server.js"]

# Built from the repository root: the app imports shared/metrics.json.
FROM node:22-alpine AS build
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
COPY shared/ /app/shared/
# Empty: the browser calls the same address that served the page.
ENV VITE_API_URL=""
RUN npm run build

FROM nginx:1.28-alpine
# Trusts nobody else unless TRUSTED_PROXY is set.
ENV TRUSTED_PROXY=127.0.0.1
COPY frontend/nginx.conf /etc/nginx/templates/default.conf.template
COPY frontend/upstream.conf.template /etc/nginx/templates/upstream.conf.template
COPY --from=build /app/frontend/dist /usr/share/nginx/html

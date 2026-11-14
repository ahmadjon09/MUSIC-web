FROM node:22.23.4-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
ARG PUBLIC_SITE_URL
ARG API_BASE_INTERNAL=http://api:7861
ENV PUBLIC_SITE_URL=$PUBLIC_SITE_URL API_BASE_INTERNAL=$API_BASE_INTERNAL
RUN npm run build
FROM node:22.23.4-bookworm-slim
WORKDIR /app
COPY --from=build /app/package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY --from=build /app/dist ./dist
USER node
ENV HOST=0.0.0.0 PORT=4321 NODE_ENV=production
EXPOSE 4321
CMD ["node", "dist/server/entry.mjs"]

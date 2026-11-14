FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
USER node
ENV NODE_ENV=production \
    PORT=7860 \
    SITE_ORIGIN=https://auralis-client.maxmudov8883.workers.dev \
    DATABASE_PATH=/tmp/auralis-data/auralis.sqlite
EXPOSE 7860
CMD ["node", "src/index.js"]

FROM node:22.23.4-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
RUN mkdir /data && chown node:node /data
USER node
ENV NODE_ENV=production PORT=7861 DATABASE_PATH=/data/auralis.sqlite
EXPOSE 7861
CMD ["node", "src/index.js"]

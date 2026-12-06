FROM node:22-alpine

WORKDIR /workspace/services/result-notification

COPY tsconfig.base.json /workspace/tsconfig.base.json
COPY services/result-notification/package*.json ./
RUN npm ci

COPY services/result-notification/src ./src
COPY services/result-notification/drizzle ./drizzle
COPY services/result-notification/drizzle.config.ts ./drizzle.config.ts
COPY services/result-notification/tsconfig.json ./tsconfig.json

EXPOSE 3002
CMD ["npm", "run", "start"]

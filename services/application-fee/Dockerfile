FROM node:22-alpine

WORKDIR /workspace/services/application-fee

COPY tsconfig.base.json /workspace/tsconfig.base.json
COPY services/application-fee/package*.json ./
RUN npm ci

COPY services/application-fee/src ./src
COPY services/application-fee/drizzle ./drizzle
COPY services/application-fee/drizzle.config.ts ./drizzle.config.ts
COPY services/application-fee/tsconfig.json ./tsconfig.json

EXPOSE 3004
CMD ["npm", "run", "start"]

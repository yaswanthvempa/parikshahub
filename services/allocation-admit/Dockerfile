FROM node:22-alpine

WORKDIR /workspace/services/allocation-admit

COPY tsconfig.base.json /workspace/tsconfig.base.json
COPY services/allocation-admit/package*.json ./
RUN npm ci

COPY services/allocation-admit/src ./src
COPY services/allocation-admit/drizzle ./drizzle
COPY services/allocation-admit/drizzle.config.ts ./drizzle.config.ts
COPY services/allocation-admit/tsconfig.json ./tsconfig.json
COPY workers/admit-card/src /workspace/workers/admit-card/src

EXPOSE 3000
CMD ["npm", "run", "start"]

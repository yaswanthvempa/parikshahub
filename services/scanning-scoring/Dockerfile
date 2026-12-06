FROM node:22-alpine

WORKDIR /workspace/services/scanning-scoring

COPY tsconfig.base.json /workspace/tsconfig.base.json
COPY services/scanning-scoring/package*.json ./
RUN npm ci

COPY services/scanning-scoring/src ./src
COPY services/scanning-scoring/drizzle ./drizzle
COPY services/scanning-scoring/drizzle.config.ts ./drizzle.config.ts
COPY services/scanning-scoring/tsconfig.json ./tsconfig.json
COPY workers/scoring/src /workspace/workers/scoring/src

EXPOSE 3001
CMD ["npm", "run", "start"]

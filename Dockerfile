# Example app: invoice extractor (build from the repository root)
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

WORKDIR /app/examples/invoice-extractor
COPY examples/invoice-extractor/package.json examples/invoice-extractor/package-lock.json ./
RUN npm ci
COPY examples/invoice-extractor/tsconfig.json ./
COPY examples/invoice-extractor/src ./src
COPY examples/invoice-extractor/samples ./samples
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
WORKDIR /app/examples/invoice-extractor
COPY --from=build /app/examples/invoice-extractor/package.json ./package.json
COPY --from=build /app/examples/invoice-extractor/dist ./dist
COPY --from=build /app/examples/invoice-extractor/samples ./samples
COPY --from=build /app/examples/invoice-extractor/node_modules ./node_modules
EXPOSE 3000
CMD ["node", "dist/main.js"]

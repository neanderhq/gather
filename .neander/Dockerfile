ARG NEANDER_RUNTIME_BASE=alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
FROM node:26.14.0-alpine3.24@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f AS tooling
RUN npm install --global pnpm@11.18.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM tooling AS build
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY . .
RUN --network=none pnpm build

FROM tooling AS production-deps
RUN pnpm install --prod --frozen-lockfile --ignore-scripts
# BlockNote's browser-only emoji picker declares a compiler peer. The bundled
# client and Node's built-in TypeScript stripping do not use that build tool.
RUN rm -rf node_modules/.pnpm/typescript@* node_modules/.pnpm/@typescript+typescript-*@*

FROM ${NEANDER_RUNTIME_BASE}
WORKDIR /app
RUN apk upgrade --no-cache \
    && apk add --no-cache ca-certificates libstdc++ libatomic libcrypto3 libssl3 \
    && addgroup -g 1000 node && adduser -D -u 1000 -G node node
COPY --from=build /usr/local/bin/node /usr/local/bin/node
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
COPY --from=production-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
COPY --chown=node:node server ./server
COPY --chown=node:node .neander/entrypoint.sh .neander/load-environment.mjs ./.neander/
USER node
EXPOSE 8080
ENTRYPOINT ["sh", ".neander/entrypoint.sh"]
CMD ["server/start.ts"]

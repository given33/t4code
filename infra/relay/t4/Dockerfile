FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 \
    RELAY_STATE_DIR=/var/lib/t4-relay RELAY_MIGRATIONS_DIR=/app/migrations/postgres
WORKDIR /app
RUN mkdir -p /var/lib/t4-relay && chown node:node /var/lib/t4-relay && chmod 700 /var/lib/t4-relay
COPY --chmod=0444 LICENSE infra/relay/dist/standalone.mjs ./
COPY --chown=node:node infra/relay/migrations/postgres ./migrations/postgres
USER node
EXPOSE 8787
CMD ["node", "standalone.mjs"]

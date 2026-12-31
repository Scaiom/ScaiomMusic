# ScaiomMusic Listening Archive Cloud Sync Server
# 零第三方依赖纯 Node.js 22 轻量镜像，非 root 用户运行，内置健康探针
FROM node:22-alpine

WORKDIR /app

COPY server.mjs /app/server.mjs

RUN mkdir -p /data && chown -R node:node /app /data

USER node

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATA_DIR=/data \
    MAX_BODY_MB=10

VOLUME ["/data"]

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "/app/server.mjs"]

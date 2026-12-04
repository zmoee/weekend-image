# 全栈镜像：Node 服务 + 已构建的前端 + SQLite 数据库（挂在 /data 卷）
FROM node:22-bookworm-slim

ENV COREPACK_NPM_REGISTRY=https://registry.npmmirror.com
RUN corepack enable && corepack prepare pnpm@12.6.0 --activate && pnpm config set registry https://registry.npmmirror.com
WORKDIR /app

# 先拷贝依赖清单，利用 Docker 层缓存
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/cli/package.json apps/cli/
COPY apps/desktop/package.json apps/desktop/
COPY apps/docs/package.json apps/docs/
COPY apps/proxy/package.json apps/proxy/
COPY apps/web/package.json apps/web/
COPY packages/model-runtime/package.json packages/model-runtime/
COPY packages/plugin-sdk/package.json packages/plugin-sdk/
COPY packages/server/package.json packages/server/
COPY packages/shared/package.json packages/shared/
COPY packages/workbench/package.json packages/workbench/
COPY plugins/api-stats/package.json plugins/api-stats/
COPY plugins/director-desk/package.json plugins/director-desk/
COPY plugins/multi-format-renderer/package.json plugins/multi-format-renderer/
COPY plugins/panorama/package.json plugins/panorama/
COPY plugins/template/package.json plugins/template/
COPY plugins/themes/package.json plugins/themes/
COPY plugins/webdav-sync/package.json plugins/webdav-sync/

RUN pnpm install --frozen-lockfile --filter "!docs"

COPY . .
RUN pnpm --filter './plugins/{multi-format-renderer,panorama}' run build \
    && pnpm build:cli

ENV NODE_ENV=production \
    CANVAS_HOST=0.0.0.0 \
    PORT=17371

WORKDIR /app
VOLUME ["/data"]
EXPOSE 17371

# 数据（SQLite、用户文件、渠道密钥）全部落在 /data
CMD ["node", "apps/cli/dist/index.js", "serve", "--data-dir", "/data", "--port", "17371"]

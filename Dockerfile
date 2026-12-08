# 十字棋：多阶段构建。构建阶段打包前端，运行阶段只带 dist + 服务端源码 + 生产依赖。
ARG NPM_REGISTRY=https://registry.npmjs.org

FROM node:24-bookworm-slim AS build
ARG NPM_REGISTRY
WORKDIR /app
RUN npm config set registry "$NPM_REGISTRY" \
 && npm install -g pnpm@11.28.5 \
 && pnpm config set registry "$NPM_REGISTRY"
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
RUN pnpm build

FROM node:24-bookworm-slim AS runtime
ARG NPM_REGISTRY
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080
RUN npm config set registry "$NPM_REGISTRY" \
 && npm install -g pnpm@11.28.5 \
 && pnpm config set registry "$NPM_REGISTRY"
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts
# 服务端直接运行 TypeScript（Node 24 原生类型擦除），所以 src/ 也要带上
COPY --from=build /app/dist ./dist
COPY server ./server
COPY src ./src

USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/index.ts"]

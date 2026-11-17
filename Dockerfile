# Etapa 1: compila el cliente (React + Vite). El resultado queda en /app/public
FROM node:22-alpine AS web
WORKDIR /app/client
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

# Etapa 2: servidor Node con el cliente ya compilado
FROM node:22-alpine
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
# El logo de los PDF y Excel se lee de client/public
COPY client/public ./client/public
COPY --from=web /app/public ./public
# Datos de demostración (se cargan a mano con bbdd-demo/importar.js)
COPY bbdd-demo ./bbdd-demo

RUN mkdir -p uploads && chown -R node:node /app
USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/app.js"]

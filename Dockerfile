FROM node:24-slim AS client
WORKDIR /app
ENV MONGOMS_DISABLE_POSTINSTALL=1
COPY package*.json ./
RUN npm ci
COPY client client
COPY shared shared
COPY types types
RUN npm run build

FROM node:24-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src src
COPY shared shared
COPY views views
COPY public public
COPY --from=client /app/public/js public/js
USER node
EXPOSE 3000
CMD ["node", "src/index.ts"]

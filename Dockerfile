FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json* ./
COPY web/package.json web/package.json
RUN npm install
COPY . .
RUN npm run build
ENV HOST=0.0.0.0
ENV DATA_DIR=/data
ENV TRADING_MODE=paper
ENV PAPER_ONLY=true
ENV ALLOW_LIVE_TRADING=false
ENV DATA_SOURCE=free
EXPOSE 8787
VOLUME ["/data"]
CMD ["node", "dist/server/index.js"]

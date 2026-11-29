FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
COPY scripts ./scripts
ENV PORT=3000 DATA_DIR=/app/data NODE_ENV=production
EXPOSE 3000
# RDS를 쓰려면 실행할 때 DB_HOST·DB_USER·DB_PASSWORD 등을 넘긴다:  docker run --env-file /etc/baduk.env ...
# (DB_HOST가 없으면 SQLite 파일 /app/data/baduk.db 사용 → -v $(pwd)/data:/app/data 로 컨테이너 밖에 보관)
VOLUME ["/app/data"]
CMD ["node", "server/index.js"]

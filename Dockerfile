FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public
ENV PORT=3000 DATA_DIR=/app/data
EXPOSE 3000
# 데이터베이스 파일(data/baduk.db)은 컨테이너 밖에 보관: docker run -v $(pwd)/data:/app/data ...
VOLUME ["/app/data"]
CMD ["node", "server/index.js"]

FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production

# sharp memakai binary siap pakai untuk Linux glibc, jadi tidak perlu build tools.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

# Folder unggahan harus ada dan bisa ditulis proses.
RUN mkdir -p uploads

ENV PORT=8080
EXPOSE 8080

CMD ["node", "server/index.js"]

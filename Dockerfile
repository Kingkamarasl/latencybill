FROM node:20-alpine

WORKDIR /app

# Install dependencies
COPY package.json package-lock.json* ./
RUN npm install

# Copy source code
COPY . .

EXPOSE 3000 1812/udp 1813/udp 3799/udp

CMD ["node", "server.js"]

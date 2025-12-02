FROM node:20

WORKDIR /app
COPY package*.json ./
RUN npm install

COPY . .

# per debugging (--inspect=0.0.0.0:9229)
EXPOSE 3000 9229

CMD ["node", "--inspect=0.0.0.0:9229", "src/index.js"]

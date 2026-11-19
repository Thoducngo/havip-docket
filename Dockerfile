FROM node:22-bookworm-slim
WORKDIR /app
COPY app/ ./
RUN chmod -R a+rX /app
CMD ["node", "nas.js"]

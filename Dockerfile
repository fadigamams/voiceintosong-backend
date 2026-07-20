# Image de base Node.js (version LTS)
FROM node:20-slim

# Installer ffmpeg (nécessaire pour le mixage audio)
RUN apt-get update && \
    apt-get install -y ffmpeg && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Installer les dépendances Node d'abord (meilleure utilisation du cache Docker)
COPY package.json package-lock.json* ./
RUN npm install --omit=dev

# Copier le reste du code
COPY . .

# Render fournit automatiquement la variable PORT — server.js l'utilise déjà
EXPOSE 3000

CMD ["node", "server.js"]

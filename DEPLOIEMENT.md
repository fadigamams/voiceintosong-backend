# Déploiement de VoiceIntoSong Backend sur Render

## 1. Pousser le code sur GitHub

Depuis Termux ou ton PC :

```bash
cd voiceintosong-backend
git init
git add .
git commit -m "Backend initial VoiceIntoSong"
git branch -M main
git remote add origin https://github.com/TON-COMPTE/voiceintosong-backend.git
git push -u origin main
```

⚠️ Vérifie que `.env` n'est PAS poussé (il est déjà dans `.dockerignore`, ajoute-le
aussi à un fichier `.gitignore` si ce n'est pas déjà fait — jamais de vraies clés
API dans un repo GitHub, même privé).

```bash
echo ".env" >> .gitignore
echo "generated-audio/" >> .gitignore
```

## 2. Créer les services sur Render (méthode Blueprint — la plus simple)

1. Va sur **render.com** → connecte-toi (ou crée un compte)
2. Clique **"New +"** → **"Blueprint"**
3. Connecte ton compte GitHub et sélectionne le repo `voiceintosong-backend`
4. Render détecte automatiquement le fichier `render.yaml` et propose de créer :
   - Un **Web Service** (ton backend, avec Docker/ffmpeg inclus)
   - Une **base de données PostgreSQL**
5. Clique **"Apply"** — Render crée les deux automatiquement et les relie

## 3. Ajouter tes vraies clés API

Dans le dashboard Render, va sur ton service `voiceintosong-backend` →
onglet **"Environment"** → ajoute manuellement (le `render.yaml` a créé les
emplacements, mais les valeurs sensibles doivent être saisies à la main) :

| Variable | Valeur |
|---|---|
| `ELEVENLABS_API_KEY` | ta clé ElevenLabs |
| `CINETPAY_API_KEY` | ta clé CinetPay (une fois le compte marchand prêt) |
| `CINETPAY_SITE_ID` | ton site ID CinetPay |
| `APP_URL` | l'URL Render de ton service une fois déployé (ex: `https://voiceintosong-backend.onrender.com`) |

`DATABASE_URL` est déjà rempli automatiquement par Render (lien avec la base créée).

## 4. Déployer

Après avoir ajouté les variables, clique **"Manual Deploy" → "Deploy latest commit"**
(ou attends le déploiement automatique après le push GitHub).

Le premier build prend plus longtemps que d'habitude (5-10 min) car Docker doit
installer ffmpeg. Les déploiements suivants seront plus rapides grâce au cache.

## 5. Vérifier que ça tourne

Une fois déployé, teste dans le navigateur :

```
https://TON-SERVICE.onrender.com/api/songs/1
```

Tu devrais recevoir une réponse JSON (même une erreur "introuvable" prouve que
le serveur répond) plutôt qu'un timeout.

## ⚠️ Limitation importante du plan gratuit/starter Render

Le stockage local (`generated-audio/`) est **effacé à chaque redéploiement**.
C'est acceptable pour tester, mais avant un vrai lancement commercial, il
faudra migrer le stockage audio vers **S3 ou Cloudflare R2** (quelques lignes
à changer dans `processGenerationPipeline` de `server.js` — je peux le faire
quand tu seras prêt pour cette étape).

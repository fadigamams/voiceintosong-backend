/**
 * VOICE INTO SONG — Backend skeleton (Node.js / Express)
 * ---------------------------------------------------------------------
 * Architecture prête à déployer (Render, Railway, Fly.io...).
 * Remplacer les clés API factices dans .env par de vraies clés avant
 * la mise en production. Chaque section marquée TODO indique un point
 * d'intégration réel à finaliser.
 * ---------------------------------------------------------------------
 */

require("dotenv").config();
const express = require("express");
const cors = require("cors");
const multer = require("multer");
const { Pool } = require("pg");

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const app = express();
app.set('trust proxy', 1);
app.use(require('./honeypot'));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

app.use(cors());
app.use(express.json());

// Dossier local de stockage des fichiers audio générés (à remplacer par
// S3/Cloudflare R2 en production — le stockage local ne survit pas à un
// redéploiement sur la plupart des hébergeurs comme Render)
const AUDIO_DIR = path.join(__dirname, "generated-audio");
if (!fs.existsSync(AUDIO_DIR)) fs.mkdirSync(AUDIO_DIR);
app.use("/audio", express.static(AUDIO_DIR));

// ---------------------------------------------------------------------
// Appels ElevenLabs réels
// ---------------------------------------------------------------------

// 1) Génère l'instrumental + structure via Eleven Music
async function generateInstrumental({ prompt, durationSeconds = 60 }) {
  const r = await fetch("https://api.elevenlabs.io/v1/music", {
    method: "POST",
    headers: {
      "xi-api-key": process.env.ELEVENLABS_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      prompt,
      music_length_ms: durationSeconds * 1000,
    }),
  });
  if (!r.ok) throw new Error(`Eleven Music a échoué : ${r.status} ${await r.text()}`);
  return Buffer.from(await r.arrayBuffer()); // audio binaire (mp3)
}

// 2) Génère la narration rythmée dans la voix clonée
async function generateVoiceNarration({ text, voiceId }) {
  const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
    method: "POST",
    headers: {
      "xi-api-key": process.env.ELEVENLABS_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      text,
      model_id: "eleven_multilingual_v2",
      voice_settings: { stability: 0.5, similarity_boost: 0.8 },
    }),
  });
  if (!r.ok) throw new Error(`Text-to-Speech a échoué : ${r.status} ${await r.text()}`);
  return Buffer.from(await r.arrayBuffer());
}

// 3) Mixe narration (voix clonée) + instrumental via ffmpeg
//    ⚠️ nécessite ffmpeg installé sur le serveur de déploiement
function mixAudio(instrumentalPath, narrationPath, outputPath) {
  return new Promise((resolve, reject) => {
    const args = [
      "-i", instrumentalPath,
      "-i", narrationPath,
      "-filter_complex",
      "[0:a]volume=0.35[instru];[1:a]volume=1.0[voix];[instru][voix]amix=inputs=2:duration=longest",
      "-y", outputPath,
    ];
    const ff = spawn("ffmpeg", args);
    let stderr = "";
    ff.stderr.on("data", (d) => (stderr += d.toString()));
    ff.on("close", (code) => {
      if (code === 0) resolve(outputPath);
      else reject(new Error(`ffmpeg a échoué (code ${code}) : ${stderr.slice(-500)}`));
    });
  });
}

// 4) Pipeline complet, exécuté en tâche de fond (non bloquant)
async function processGenerationPipeline(songId, { lyrics, style, voiceId }) {
  try {
    const stylePrompts = {
      pop: "pop lumineuse, rythme entraînant, refrain accrocheur",
      ballad: "ballade émotionnelle, piano, tempo lent",
      afro: "afrobeat moderne, groove percussif, énergie festive",
      acoustic: "folk acoustique, guitare sèche, ambiance intime",
    };
    const prompt = stylePrompts[style] || "chanson pop originale";

    const [instrumentalBuf, narrationBuf] = await Promise.all([
      generateInstrumental({ prompt, durationSeconds: 60 }),
      generateVoiceNarration({ text: lyrics, voiceId }),
    ]);

    const instruPath = path.join(AUDIO_DIR, `${songId}-instru.mp3`);
    const narrationPath = path.join(AUDIO_DIR, `${songId}-narration.mp3`);
    const outputPath = path.join(AUDIO_DIR, `${songId}-final.mp3`);

    fs.writeFileSync(instruPath, instrumentalBuf);
    fs.writeFileSync(narrationPath, narrationBuf);
    await mixAudio(instruPath, narrationPath, outputPath);

    const audioUrl = `/audio/${songId}-final.mp3`;
    await pool.query(`UPDATE songs SET status = 'ready', audio_url = $1 WHERE id = $2`, [audioUrl, songId]);

    // Nettoyage des fichiers intermédiaires (garde seulement le mix final)
    fs.unlinkSync(instruPath);
    fs.unlinkSync(narrationPath);
  } catch (err) {
    console.error(`Échec génération chanson #${songId} :`, err.message);
    await pool.query(`UPDATE songs SET status = 'failed' WHERE id = $1`, [songId]);
  }
}

// ---------------------------------------------------------------------
// Base de données (PostgreSQL) — schéma minimal
// ---------------------------------------------------------------------
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function ensureSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      auth_provider TEXT DEFAULT 'email',
      created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS voice_profiles (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id),
      elevenlabs_voice_id TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS songs (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id),
      voice_profile_id INTEGER REFERENCES voice_profiles(id),
      lyrics TEXT,
      style TEXT,
      status TEXT DEFAULT 'pending', -- pending | processing | ready | failed
      is_trial BOOLEAN DEFAULT true,
      audio_url TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS trial_usage (
      user_id INTEGER REFERENCES users(id) PRIMARY KEY,
      trials_used INTEGER DEFAULT 0,
      last_trial_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id),
      song_id INTEGER REFERENCES songs(id),
      transaction_id TEXT UNIQUE NOT NULL,
      amount INTEGER NOT NULL,
      currency TEXT DEFAULT 'XOF',
      status TEXT DEFAULT 'pending', -- pending | completed | failed
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
}

// ---------------------------------------------------------------------
// Auth — email/OAuth (squelette). En prod : passport.js ou Auth0/Clerk
// pour Google/Apple sign-in, standard attendu par les investisseurs.
// ---------------------------------------------------------------------
app.post("/api/auth/register", async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: "email requis" });
  try {
    const result = await pool.query(
      `INSERT INTO users (email) VALUES ($1)
       ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
       RETURNING id, email`,
      [email]
    );
    res.json({ user: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: "erreur serveur" });
  }
});

// ---------------------------------------------------------------------
// Étape 1 — Clonage vocal (ElevenLabs, API officielle)
// Doc : https://elevenlabs.io/docs/api-reference/voices/add
// ---------------------------------------------------------------------
app.post("/api/voice/clone", upload.single("audio"), async (req, res) => {
  const { userId } = req.body;
  if (!req.file) return res.status(400).json({ error: "échantillon audio requis" });

  try {
    const form = new FormData();
    form.append("name", `voice_user_${userId}_${Date.now()}`);
    form.append("files", new Blob([req.file.buffer]), "sample.wav");

    const r = await fetch("https://api.elevenlabs.io/v1/voices/add", {
      method: "POST",
      headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY },
      body: form,
    });
    if (!r.ok) throw new Error(`Clonage vocal échoué : ${r.status} ${await r.text()}`);
    const data = await r.json();
    const voiceId = data.voice_id;

    const inserted = await pool.query(
      `INSERT INTO voice_profiles (user_id, elevenlabs_voice_id) VALUES ($1, $2) RETURNING id`,
      [userId, voiceId]
    );

    res.json({ voiceProfileId: inserted.rows[0].id, voiceId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "échec du clonage vocal" });
  }
});

// ---------------------------------------------------------------------
// Étape 2 — Génération de la chanson
// Combine : (a) génération de l'instrumental (API musicale externe)
//           (b) synthèse vocale chantée avec la voix clonée
//           (c) mixage final
// ---------------------------------------------------------------------
app.post("/api/songs/generate", async (req, res) => {
  const { userId, voiceProfileId, lyrics, style, isTrial } = req.body;

  try {
    // Vérification du quota d'essai gratuit
    if (isTrial) {
      const usage = await pool.query(
        `SELECT trials_used FROM trial_usage WHERE user_id = $1`,
        [userId]
      );
      const used = usage.rows[0]?.trials_used || 0;
      if (used >= 1) {
        return res.status(403).json({ error: "essai gratuit déjà utilisé" });
      }
    }

    const songResult = await pool.query(
      `INSERT INTO songs (user_id, voice_profile_id, lyrics, style, status, is_trial)
       VALUES ($1, $2, $3, $4, 'processing', $5) RETURNING id`,
      [userId, voiceProfileId, lyrics, style, !!isTrial]
    );
    const songId = songResult.rows[0].id;

    // Récupérer le voiceId ElevenLabs lié à ce profil vocal
    const voiceProfile = await pool.query(
      `SELECT elevenlabs_voice_id FROM voice_profiles WHERE id = $1`,
      [voiceProfileId]
    );
    const voiceId = voiceProfile.rows[0]?.elevenlabs_voice_id;

    // Lancement en tâche de fond — ne bloque pas la réponse HTTP.
    // ⚠️ En production, remplacer par une vraie file d'attente (BullMQ/Redis)
    // pour gérer les échecs, les reprises et la montée en charge.
    processGenerationPipeline(songId, { lyrics, style, voiceId });

    if (isTrial) {
      await pool.query(
        `INSERT INTO trial_usage (user_id, trials_used, last_trial_at)
         VALUES ($1, 1, now())
         ON CONFLICT (user_id) DO UPDATE SET trials_used = trial_usage.trials_used + 1, last_trial_at = now()`,
        [userId]
      );
    }

    res.json({ songId, status: "processing" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "échec de la génération" });
  }
});

// Statut / polling de la génération (le front interroge cet endpoint)
app.get("/api/songs/:id", async (req, res) => {
  const result = await pool.query(`SELECT * FROM songs WHERE id = $1`, [req.params.id]);
  if (!result.rows[0]) return res.status(404).json({ error: "introuvable" });
  res.json(result.rows[0]);
});

// ---------------------------------------------------------------------
// Paiement — CinetPay
// Couvre Orange Money CI, Wave CI, MTN MoMo CI, Moov Africa CI,
// ainsi que Visa/Mastercard pour les paiements internationaux.
// Doc : https://docs.cinetpay.com/api/1.0-fr/checkout/initialisation
// Compte marchand à créer sur https://www.cinetpay.com
// ---------------------------------------------------------------------
app.post("/api/payments/cinetpay/init", async (req, res) => {
  const { userId, songId, amount, currency = "XOF", customerName, customerEmail, customerPhone } = req.body;

  try {
    const transactionId = `song_${songId}_${Date.now()}`;

    // TODO: appel réel à l'API CinetPay. Exemple d'intégration :
    //
    // const r = await fetch("https://api-checkout.cinetpay.com/v2/payment", {
    //   method: "POST",
    //   headers: { "Content-Type": "application/json" },
    //   body: JSON.stringify({
    //     apikey: process.env.CINETPAY_API_KEY,
    //     site_id: process.env.CINETPAY_SITE_ID,
    //     transaction_id: transactionId,
    //     amount: amount,              // ex: 2999 (XOF, montant entier)
    //     currency: currency,          // "XOF" pour la zone UEMOA
    //     description: `Chanson VoiceIntoSong #${songId}`,
    //     customer_name: customerName,
    //     customer_email: customerEmail,
    //     customer_phone_number: customerPhone,
    //     notify_url: `${process.env.APP_URL}/api/payments/cinetpay/webhook`,
    //     return_url: `${process.env.APP_URL}/payment/success`,
    //     channels: "ALL",             // ALL = carte + tous les mobile money disponibles
    //   }),
    // });
    // const data = await r.json();
    // → data.data.payment_url : lien à ouvrir/rediriger côté client (choix Orange Money/Wave/MTN/Moov/carte)

    const paymentUrl = "https://checkout.cinetpay.com/FAKE_PAYMENT_LINK"; // placeholder

    await pool.query(
      `INSERT INTO payments (user_id, song_id, transaction_id, amount, currency, status)
       VALUES ($1, $2, $3, $4, $5, 'pending')`,
      [userId, songId, transactionId, amount, currency]
    );

    res.json({ transactionId, paymentUrl });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "échec de l'initialisation du paiement" });
  }
});

// Webhook CinetPay — confirmation de paiement (appelé par CinetPay, pas par le front)
app.post("/api/payments/cinetpay/webhook", async (req, res) => {
  const { cpm_trans_id, cpm_result } = req.body; // champs réels envoyés par CinetPay

  try {
    // TODO: vérifier la transaction auprès de CinetPay avant de valider (ne jamais
    // faire confiance uniquement au webhook entrant — toujours reconfirmer via
    // GET https://api-checkout.cinetpay.com/v2/payment/check avec la transaction_id)

    const status = cpm_result === "00" ? "completed" : "failed";
    await pool.query(
      `UPDATE payments SET status = $1 WHERE transaction_id = $2`,
      [status, cpm_trans_id]
    );

    if (status === "completed") {
      await pool.query(
        `UPDATE songs SET is_trial = false
         WHERE id = (SELECT song_id FROM payments WHERE transaction_id = $1)`,
        [cpm_trans_id]
      );
    }

    res.sendStatus(200);
  } catch (err) {
    console.error(err);
    res.sendStatus(500);
  }
});

// ---------------------------------------------------------------------
const PORT = process.env.PORT || 3000;
ensureSchema()
  .then(() => app.listen(PORT, () => console.log(`VoiceIntoSong API sur le port ${PORT}`)))
  .catch((err) => {
    console.error("Erreur d'initialisation du schéma :", err);
    process.exit(1);
  });

require('dotenv').config();
const express = require('express');
const cron = require('node-cron');
const fs = require('fs');
const connectDB = require('./config/db');
const { generateStory } = require('./services/llmService');
const { generateImage } = require('./services/imageService');
const { getStoryPdf } = require('./services/pdfService');
const Story = require('./models/Story');
const Subscriber = require('./models/Subscriber');
const Request = require('./models/Request');
const { CATEGORY_MIN_AMOUNT } = require('./models/Request');
const webpush = require('web-push');
const { uploadImageFromUrl } = require('./services/cloudService');
const mongoose = require('mongoose');
const { enqueueVideo, getVideoState } = require('./services/videoJobs');
const { renderStoryPage, slugify } = require('./services/storyTemplates');

// URL publique du site (notifications, pages d'histoires, lien publicitaire du PDF)
const SITE_URL = (process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || 'https://parabole-bible-service.onrender.com').replace(/\/+$/, '');
const { startKeepAlive } = require('./services/keepAlive');
const { narrateAndUpload } = require('./services/ttsService');

const app = express();
app.use(express.json());

const path = require('path');

// Exposer le dossier public (HTML, CSS, JS et les PDFs générés)
app.use(express.static(path.join(__dirname, 'public')));

// Route légère pour le keep-alive et le "Health Check Path" de Render (pas de base de données, réponse minimale)
app.get('/healthz', (req, res) => res.status(200).send('ok'));

// Configuration Web Push
webpush.setVapidDetails(
    process.env.EMAIL_CONTACT,
    process.env.PUBLIC_VAPID_KEY,
    process.env.PRIVATE_VAPID_KEY
);

// --- NOUVELLE ROUTE POUR SAUVEGARDER L'ABONNEMENT ---
app.post('/api/subscribe', async (req, res) => {
    try {
        const subscription = req.body;
        // On sauvegarde l'objet d'abonnement dans MongoDB
        const newSub = new Subscriber({ subscription });
        await newSub.save();
        res.status(201).json({ message: "Abonnement Push réussi !" });
    } catch (error) {
        console.error("Erreur d'abonnement:", error);
        res.status(500).json({ error: "Erreur serveur" });
    }
});

// --- ROUTES API POUR LE SYSTÈME DE REQUÊTES ("DONNER UN COUP DE POUCE") ---

// Génère un code utilisateur unique de 6 caractères alphanumériques (sans caractères ambigus)
const AMBIGUOUS_CHARS = '0O1Il';
function generateUserCode() {
    const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    let code;
    do {
        code = '';
        for (let i = 0; i < 6; i++) {
            code += chars.charAt(Math.floor(Math.random() * chars.length));
        }
    } while (AMBIGUOUS_CHARS.split('').some(c => code.includes(c)));
    return code;
}

// Labels des catégories pour le tri et l'affichage
const CATEGORY_LABELS = {
    bug: 'Bug / erreur',
    ux: 'Expérience utilisateur',
    tech: 'Architecturale / technique'
};
// Ordre de priorité d'affichage sur la page de suivi
const CATEGORY_ORDER = { bug: 1, ux: 2, tech: 3 };

// Création d'une nouvelle requête
app.post('/api/requests', async (req, res) => {
    try {
        const { category, message, amount, network, transactionRef } = req.body;

        // Validation des champs requis
        if (!category || !message || amount === undefined) {
            return res.status(400).json({ error: "Catégorie, message et montant sont requis." });
        }
        if (!CATEGORY_MIN_AMOUNT[category]) {
            return res.status(400).json({ error: "Catégorie invalide." });
        }

        const minAmount = CATEGORY_MIN_AMOUNT[category];

        // Vérification du montant minimum par catégorie
        if (Number(amount) < minAmount) {
            return res.status(400).json({
                error: `Le montant minimum pour cette catégorie est de ${minAmount} $.`,
                minAmount
            });
        }

        // Génération d'un code utilisateur unique (avec vérification d'unicité en BD)
        let userCode;
        let attempts = 0;
        while (attempts < 10) {
            userCode = generateUserCode();
            const exists = await Request.findOne({ userCode });
            if (!exists) break;
            attempts++;
        }

        const newRequest = new Request({
            category,
            message: String(message).trim(),
            amount: Number(amount),
            network: network ? String(network) : undefined,
            transactionRef: transactionRef ? String(transactionRef).trim() : undefined,
            amountOk: Number(amount) >= minAmount,
            userCode
        });

        await newRequest.save();

        res.status(201).json({
            message: "Requête envoyée avec succès.",
            id: newRequest._id,
            userCode,
            categoryLabel: CATEGORY_LABELS[category]
        });
    } catch (error) {
        console.error("Erreur lors de la création de la requête:", error);
        res.status(500).json({ error: "Erreur serveur" });
    }
});

// Récupération des requêtes, triées : bug, ux, tech, puis confirmées
app.get('/api/requests', async (req, res) => {
    try {
        const requests = await Request.find().lean();
        const sorted = requests.sort((a, b) => {
            // "Confirmé" = les deux checks cochés -> va à la fin
            const aConfirmed = a.devCheck && a.userCheck;
            const bConfirmed = b.devCheck && b.userCheck;
            if (aConfirmed !== bConfirmed) return aConfirmed ? 1 : -1;
            // Même statut confirmé/non -> tri par priorité de catégorie
            const catDiff = CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category];
            if (catDiff !== 0) return catDiff;
            // Même catégorie -> du plus ancien au plus récent (file d'attente)
            return new Date(a.createdAt) - new Date(b.createdAt);
        });
        res.status(200).json(sorted.map(r => ({ ...r, categoryLabel: CATEGORY_LABELS[r.category] })));
    } catch (error) {
        console.error("Erreur lors de la récupération des requêtes:", error);
        res.status(500).json({ error: "Erreur serveur" });
    }
});

// 1er accusé de réception : le développeur a effectué la modification (protégé par DEV_CODE)
app.post('/api/requests/:id/dev-check', async (req, res) => {
    try {
        const { devCode } = req.body;
        if (!devCode || devCode !== process.env.DEV_CODE) {
            return res.status(403).json({ error: "Code développeur incorrect." });
        }
        const request = await Request.findById(req.params.id);
        if (!request) return res.status(404).json({ error: "Requête introuvable." });

        request.devCheck = !request.devCheck;
        request.devCheckAt = request.devCheck ? new Date() : null;
        await request.save();

        res.status(200).json({ devCheck: request.devCheck, message: "Accusé développeur mis à jour." });
    } catch (error) {
        console.error("Erreur dev-check:", error);
        res.status(500).json({ error: "Erreur serveur" });
    }
});

// 2e accusé de réception : l'utilisateur a constaté la modification (protégé par son code unique)
app.post('/api/requests/:id/user-check', async (req, res) => {
    try {
        const { userCode } = req.body;
        const request = await Request.findById(req.params.id);
        if (!request) return res.status(404).json({ error: "Requête introuvable." });

        if (!userCode || userCode.toUpperCase() !== request.userCode) {
            return res.status(403).json({ error: "Code utilisateur incorrect." });
        }

        request.userCheck = !request.userCheck;
        request.userCheckAt = request.userCheck ? new Date() : null;
        await request.save();

        res.status(200).json({ userCheck: request.userCheck, message: "Accusé utilisateur mis à jour." });
    } catch (error) {
        console.error("Erreur user-check:", error);
        res.status(500).json({ error: "Erreur serveur" });
    }
});

// --- NOUVELLE ROUTE API ---
// Permet au frontend de récupérer la liste des histoires
app.get('/api/stories', async (req, res) => {
    try {
        // Récupère toutes les histoires, triées de la plus récente à la plus ancienne
        // .lean() + on n'envoie pas toutes les scènes à la page d'accueil, juste un indicateur "hasVideo"
        const stories = await Story.find().sort({ createdAt: -1 }).lean();
        res.status(200).json(stories.map(({ scenes, ...story }) => ({
            ...story,
            hasVideo: Array.isArray(scenes) && scenes.length > 0
        })));
    } catch (error) {
        console.error("Erreur lors de la récupération :", error);
        res.status(500).json({ message: "Erreur serveur" });
    }
});

// --- PAGE HTML D'UNE HISTOIRE ---
// Générée à partir de la base de données (le disque de Render est éphémère : aucune page n'est stockée).
app.get('/histoire/:id', async (req, res) => {
    try {
        const { id } = req.params;
        if (!mongoose.isValidObjectId(id)) return res.status(404).send('Histoire introuvable.');

        const story = await Story.findById(id).lean();
        if (!story) return res.status(404).send('Histoire introuvable.');

        // Anciennes histoires sans scènes en base : on garde leur ancien PDF
        if (!story.scenes || story.scenes.length === 0) {
            return story.pdfUrl ? res.redirect(story.pdfUrl) : res.status(404).send('Histoire indisponible.');
        }

        res.set('Cache-Control', 'public, max-age=300');
        res.type('html').send(renderStoryPage(story, SITE_URL));
    } catch (error) {
        console.error("Erreur page histoire :", error);
        res.status(500).send('Erreur serveur.');
    }
});

// --- PDF À LA DEMANDE ---
// Fabriqué à la première demande (quelques secondes), puis servi depuis un cache temporaire.
app.get('/histoire/:id/pdf', async (req, res) => {
    try {
        const { id } = req.params;
        if (!mongoose.isValidObjectId(id)) return res.status(404).send('Histoire introuvable.');

        const story = await Story.findById(id).lean();
        if (!story) return res.status(404).send('Histoire introuvable.');
        if (!story.scenes || story.scenes.length === 0) {
            return story.pdfUrl ? res.redirect(story.pdfUrl) : res.status(404).send('PDF indisponible.');
        }

        const filePath = await getStoryPdf(story, SITE_URL);
        res.download(filePath, `${slugify(story.title)}.pdf`);
    } catch (error) {
        console.error("Erreur génération PDF :", error);
        if (!res.headersSent) res.status(500).send('Impossible de générer le PDF pour le moment. Réessayez dans un instant.');
    }
});

// --- VIDÉO ---
// La vidéo est normalement compilée (et envoyée sur YouTube) par la pipeline, juste après la publication.
// Cette route ne fait que lire l'état ; elle ne lance une compilation qu'en secours (fichier perdu après un redémarrage).
app.get('/api/stories/:id/video', async (req, res) => {
    try {
        const { id } = req.params;
        if (!mongoose.isValidObjectId(id)) {
            return res.status(400).json({ error: "Identifiant invalide." });
        }

        const story = await Story.findById(id).lean();
        if (!story || !story.scenes || story.scenes.length === 0) {
            return res.status(404).json({ error: "Aucune vidéo disponible pour cette histoire." });
        }

        const state = getVideoState(story);
        if (state.status === 'processing') return res.status(202).json(state);
        if (state.status === 'error') {
            return res.status(500).json({ status: 'error', error: "La compilation de la vidéo a échoué. Réessayez." });
        }
        return res.json(state);
    } catch (error) {
        console.error("Erreur route vidéo :", error);
        res.status(500).json({ error: "Erreur serveur" });
    }
});

// Déclenchement manuel (développeur) : compile + envoie sur YouTube une histoire existante (rattrapage des anciennes histoires)
app.post('/api/admin/stories/:id/video', async (req, res) => {
    try {
        const { devCode } = req.body || {};
        if (!devCode || devCode !== process.env.DEV_CODE) {
            return res.status(403).json({ error: "Code développeur incorrect." });
        }
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ error: "Identifiant invalide." });
        }
        enqueueVideo(req.params.id); // en arrière-plan
        res.status(202).json({ message: "Compilation / envoi YouTube mis en file d'attente." });
    } catch (error) {
        console.error("Erreur admin vidéo :", error);
        res.status(500).json({ error: "Erreur serveur" });
    }
});



// S'assurer que le dossier des vidéos existe (les PDF ne sont plus écrits dans public/)
if (!fs.existsSync('./public/videos')){
    fs.mkdirSync('./public/videos', { recursive: true });
}

connectDB();

async function runParabolePipeline() {
    console.log("=== Lancement de la Pipeline Parabole ===");
    try {
        // 1. Génération de l'histoire
        console.log("1. Rédaction de l'histoire...");
        const storyData = await generateStory();

        // 2. Génération de la couverture, puis sécurisation sur le Cloud
        console.log("2. Création de la couverture...");
        const coverPrompt = `Cover art for a book titled '${storyData.titre}'. Main character: ${storyData.consistance.personnagePrincipal}.`;
        const tempCoverPath = await generateImage(coverPrompt);
        const cloudCoverUrl = await uploadImageFromUrl(tempCoverPath, 'parabole_covers');
        await fs.promises.unlink(tempCoverPath).catch(() => {});
        console.log(`Couverture sécurisée à l'adresse : ${cloudCoverUrl}`);

        // 3. Illustration + narration de chaque scène (URLs Cloudinary permanentes)
        console.log("3. Illustration des scènes...");
        const scenesForDb = [];
        for (const scene of storyData.scenes) {
            console.log('Illustration de la scène...');
            const tempImagePath = await generateImage(scene.imagePrompt, cloudCoverUrl);
            // Si l'envoi échoue, on arrête la pipeline : une histoire sans image permanente ne pourrait ni s'afficher, ni donner de PDF/vidéo
            const permanentUrl = await uploadImageFromUrl(tempImagePath, 'parabole_scenes');
            await fs.promises.unlink(tempImagePath).catch(() => {});

            // Narration à voix haute (Gemini TTS) : générée UNE fois ici, réutilisée par la voix IA du site et par la vidéo
            let audioUrl, audioDuration;
            try {
                console.log('Narration de la scène...');
                ({ audioUrl, audioDuration } = await narrateAndUpload(scene.texte));
            } catch (err) {
                console.error("Narration échouée (la scène n'aura pas de voix IA) :", err.message);
            }

            scenesForDb.push({ texte: scene.texte, imageUrl: permanentUrl, audioUrl, audioDuration });
        }

        // 4. Sauvegarde en Base de Données (plus de PDF stocké : il est généré à la demande depuis la page de l'histoire)
        console.log("4. Sauvegarde en BD...");
        const newStory = new Story({
            title: storyData.titre,
            verse: storyData.verset,
            coverImageUrl: cloudCoverUrl,
            scenes: scenesForDb
        });
        await newStory.save();
        const storyUrl = `${SITE_URL}/histoire/${newStory._id}`;
        console.log(`Histoire publiée : ${storyUrl}`);

        // 5. ENVOI DES NOTIFICATIONS PUSH (le lien ouvre la page de l'histoire)
        console.log("5. Envoi des notifications...");
        const payload = JSON.stringify({
            title: "Nouvelle Parabole Disponible !",
            body: `L'histoire du jour inspirée de ${storyData.verset} vient de sortir.`,
            url: storyUrl
        });

        const subscribers = await Subscriber.find();
        const pushPromises = subscribers.map(sub =>
            webpush.sendNotification(sub.subscription, payload)
            .catch(err => {
                console.error("Erreur d'envoi à un abonné (peut-être désinscrit):", err);
                if (err.statusCode === 410) {
                    return Subscriber.deleteOne({ _id: sub._id });
                }
            })
        );
        await Promise.all(pushPromises);

        // 6. Préparation du PDF (cache) : le premier clic sur "Télécharger le PDF" sera instantané.
        //    Un échec ici est sans gravité : le PDF sera fabriqué à la demande.
        try {
            console.log("6. Préparation du PDF...");
            await getStoryPdf(newStory.toObject(), SITE_URL);
        } catch (err) {
            console.error("Pré-génération du PDF échouée (il sera fabriqué à la demande) :", err.message);
        }

        // 7. Compilation de la vidéo, puis envoi sur YouTube : la vidéo est prête quand l'utilisateur clique sur "Vidéo".
        //    (Séquentiel : PDF puis vidéo, pour ne jamais faire tourner Chromium et FFmpeg en même temps.)
        console.log("7. Compilation de la vidéo (et envoi YouTube)...");
        await enqueueVideo(newStory._id);

        console.log("=== Pipeline terminée avec succès ! ===");
    } catch (error) {
        console.error("Erreur lors de l'exécution de la pipeline :", error);
    }
}

// Planification de la tâche : S'exécute tous les jours à 18h00 (Heure d'Afrique Centrale)
//cron.schedule('0 18 * * *', () => {
//    runParabolePipeline();
//}, {
//    scheduled: true,
//    timezone: "Africa/Bujumbura" // Fuseau horaire UTC+2 équivalent à Goma
//});

// Route temporaire de secours en GET (accessible directement depuis ton navigateur)
app.get('/api/generate-now', async (req, res) => {
    try {
        runParabolePipeline(); // Lance la pipeline en arrière-plan
        res.send("<h1>🚀 Pipeline lancée ! Regarde tes logs sur Render.</h1>");
    } catch (error) {
        res.status(500).send("Erreur lors du lancement : " + error.message);
    }
});

// Route manuelle pour déclencher la pipeline
app.post('/api/generate', async (req, res) => {
    runParabolePipeline(); // Non-bloquant
    res.status(202).json({ message: "Génération lancée en arrière-plan." });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Serveur Parabole en écoute sur le port ${PORT}`);
    startKeepAlive(); // le site se ping lui-même toutes les 14 min pour ne pas s'endormir
});
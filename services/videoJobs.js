const fs = require('fs');
const path = require('path');
const Story = require('../models/Story');
const { generateStoryVideo, computeDurations, pruneVideos } = require('./videoService');
const { isYouTubeConfigured, uploadVideoToYouTube } = require('./youtubeService');

// Centralise tout ce qui touche à la vidéo d'une histoire :
//   - compilation FFmpeg (une seule à la fois, pour ménager la RAM/CPU de Render)
//   - envoi sur la chaîne YouTube "Parabole" (si les clés sont configurées)
// Utilisé à la fois par la pipeline de publication et par la route "vidéo" (secours à la demande).

const SITE_URL = (process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || 'https://parabole-bible-service.onrender.com').replace(/\/+$/, '');
const VIDEO_DIR = path.join(__dirname, '..', 'public', 'videos');
const MAX_CACHED_VIDEOS = parseInt(process.env.MAX_CACHED_VIDEOS || '10', 10);
// VIDEO_PREFER_YOUTUBE=true : le site lit la vidéo via YouTube même si le fichier local existe encore
const PREFER_YOUTUBE = process.env.VIDEO_PREFER_YOUTUBE === 'true';
const YT_RETRY_COOLDOWN_MS = 6 * 60 * 60 * 1000; // pas plus d'une nouvelle tentative d'envoi YouTube toutes les 6 h par histoire

const jobs = new Map();            // storyId -> { status: 'processing' | 'error', error?, promise }
const lastYouTubeAttempt = new Map();
let queue = Promise.resolve();

const localPath = (id) => path.join(VIDEO_DIR, `video-${id}.mp4`);
const localExists = (id) => fs.existsSync(localPath(id));

async function runJob(id) {
    const doc = await Story.findById(id);
    if (!doc || !doc.scenes || doc.scenes.length === 0) {
        throw new Error('Histoire introuvable ou sans scènes.');
    }
    const story = doc.toObject();
    const file = localPath(id);

    // 1. Compilation (sauf si le fichier existe déjà : cas d'une simple relance de l'envoi YouTube)
    if (!fs.existsSync(file)) {
        await fs.promises.mkdir(VIDEO_DIR, { recursive: true });
        console.log(`🎬 Compilation de la vidéo : ${story.title}`);
        await generateStoryVideo(story.scenes, file);
        await pruneVideos(VIDEO_DIR, MAX_CACHED_VIDEOS);
        console.log(`✅ Vidéo prête : ${path.basename(file)}`);
    }

    // 2. Envoi sur YouTube (un échec ici ne doit jamais faire échouer la vidéo locale)
    if (isYouTubeConfigured() && !doc.youtubeId) {
        lastYouTubeAttempt.set(id, Date.now());
        try {
            console.log(`📤 Envoi sur YouTube : ${story.title}`);
            const description = [
                `Une parabole moderne inspirée de ${story.verse}.`,
                '',
                `📖 Lire l'histoire, la télécharger en PDF ou l'écouter : ${SITE_URL}/histoire/${id}`,
                `🔔 Une nouvelle histoire chaque jour : ${SITE_URL}/`,
                '',
                '#Parabole #Bible #Foi #Histoire'
            ].join('\n');

            const { videoId, privacyStatus } = await uploadVideoToYouTube({
                filePath: file,
                title: `${story.title} — Parabole`,
                description,
                tags: ['Parabole', 'Bible', 'histoire', 'foi', 'Jésus', story.verse].filter(Boolean)
            });

            doc.youtubeId = videoId;
            doc.youtubePrivacy = privacyStatus;
            await doc.save();
            console.log(`✅ YouTube : https://www.youtube.com/watch?v=${videoId} (${privacyStatus})`);
            if (privacyStatus === 'private') {
                console.warn("⚠️ La vidéo YouTube est en mode PRIVÉ : le projet Google Cloud n'a pas encore passé l'audit YouTube API. Elle ne sera pas intégrée sur le site tant qu'elle est privée.");
            }
        } catch (err) {
            const detail = err.errors?.[0]?.reason || err.message;
            console.error(`❌ Envoi YouTube échoué (${detail}). La vidéo reste disponible depuis le site.`);
        }
    }
}

// Met la compilation en file d'attente (sans doublon). La promesse retournée ne rejette jamais.
function enqueueVideo(storyId) {
    const id = String(storyId);
    const existing = jobs.get(id);
    if (existing && existing.status === 'processing') return existing.promise;

    const job = { status: 'processing' };
    jobs.set(id, job);
    job.promise = queue
        .then(() => runJob(id))
        .then(() => { jobs.delete(id); })
        .catch((err) => {
            console.error('Erreur de compilation vidéo :', err);
            job.status = 'error';
            job.error = err.message;
        });
    queue = job.promise;
    return job.promise;
}

// Ce que le site doit savoir pour afficher la vidéo d'une histoire (synchrone, rapide)
function getVideoState(story) {
    const id = String(story._id);

    const job = jobs.get(id);
    if (job && job.status === 'processing') return { status: 'processing' };
    if (job && job.status === 'error') {
        jobs.delete(id); // le prochain clic relancera une tentative
        return { status: 'error', error: job.error };
    }

    const hasLocal = localExists(id);
    const youtubeUsable = !!story.youtubeId && story.youtubePrivacy !== 'private';

    if (hasLocal || youtubeUsable) {
        // Fichier présent mais jamais envoyé sur YouTube (clés ajoutées plus tard, échec précédent...) : nouvelle tentative discrète
        if (hasLocal && !story.youtubeId && isYouTubeConfigured()
            && Date.now() - (lastYouTubeAttempt.get(id) || 0) > YT_RETRY_COOLDOWN_MS) {
            lastYouTubeAttempt.set(id, Date.now());
            enqueueVideo(id);
        }
        const useLocal = hasLocal && !(PREFER_YOUTUBE && youtubeUsable);
        return {
            status: 'ready',
            videoUrl: useLocal ? `/videos/video-${id}.mp4` : null,
            youtubeId: youtubeUsable ? story.youtubeId : null,
            durations: computeDurations(story.scenes),
            captions: story.scenes.map(s => s.texte)
        };
    }

    // Ni fichier local (redémarrage de Render) ni YouTube : on recompile
    enqueueVideo(id);
    return { status: 'processing' };
}

module.exports = { enqueueVideo, getVideoState };

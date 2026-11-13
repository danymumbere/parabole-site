const fs = require('fs');
const { google } = require('googleapis');

// ==========================================
// CONFIGURATION (variables d'environnement)
// ==========================================
// YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN : voir scripts/youtubeAuth.js
// YOUTUBE_PRIVACY      : public (défaut) | unlisted | private
// YOUTUBE_CATEGORY_ID  : 22 (défaut, "People & Blogs") ; 27 = Éducation, 29 = Associations & activisme
// YOUTUBE_UPLOAD=false : désactive l'envoi sans supprimer les clés

function isYouTubeConfigured() {
    return process.env.YOUTUBE_UPLOAD !== 'false'
        && !!(process.env.YOUTUBE_CLIENT_ID && process.env.YOUTUBE_CLIENT_SECRET && process.env.YOUTUBE_REFRESH_TOKEN);
}

let client = null;
function getClient() {
    if (!client) {
        const auth = new google.auth.OAuth2(process.env.YOUTUBE_CLIENT_ID, process.env.YOUTUBE_CLIENT_SECRET);
        auth.setCredentials({ refresh_token: process.env.YOUTUBE_REFRESH_TOKEN });
        client = google.youtube({ version: 'v3', auth });
    }
    return client;
}

// YouTube refuse "<" et ">" dans les titres/descriptions
const clean = (s) => String(s || '').replace(/[<>]/g, '');

/**
 * Envoie un fichier MP4 sur la chaîne liée au jeton OAuth.
 * Retourne { videoId, privacyStatus } (privacyStatus peut être "private" si le projet API n'est pas encore validé par Google).
 */
async function uploadVideoToYouTube({ filePath, title, description, tags = [] }) {
    const youtube = getClient();
    const res = await youtube.videos.insert({
        part: ['snippet', 'status'],
        requestBody: {
            snippet: {
                title: clean(title).slice(0, 100),
                description: clean(description).slice(0, 5000),
                tags,
                categoryId: process.env.YOUTUBE_CATEGORY_ID || '22',
                defaultLanguage: 'fr',
                defaultAudioLanguage: 'fr'
            },
            status: {
                privacyStatus: process.env.YOUTUBE_PRIVACY || 'public',
                selfDeclaredMadeForKids: false,
                embeddable: true
            }
        },
        media: { body: fs.createReadStream(filePath) }
    });

    return {
        videoId: res.data.id,
        privacyStatus: res.data.status?.privacyStatus || 'unknown'
    };
}

module.exports = { isYouTubeConfigured, uploadVideoToYouTube };

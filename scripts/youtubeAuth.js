// Script À LANCER UNE SEULE FOIS, sur votre ordinateur, pour obtenir le YOUTUBE_REFRESH_TOKEN de la chaîne "Parabole".
//   1. Mettez YOUTUBE_CLIENT_ID et YOUTUBE_CLIENT_SECRET dans votre .env local
//   2. node scripts/youtubeAuth.js
//   3. Ouvrez le lien affiché, connectez-vous avec le compte/la chaîne PARABOLE (pas votre compte personnel)
//   4. Copiez le refresh token affiché dans les variables d'environnement de Render
require('dotenv').config();
const http = require('http');
const { google } = require('googleapis');

const PORT = 53682;
const REDIRECT_URI = `http://127.0.0.1:${PORT}/oauth2callback`;

if (!process.env.YOUTUBE_CLIENT_ID || !process.env.YOUTUBE_CLIENT_SECRET) {
    console.error('YOUTUBE_CLIENT_ID et YOUTUBE_CLIENT_SECRET doivent être définis dans .env');
    process.exit(1);
}

const oauth2 = new google.auth.OAuth2(process.env.YOUTUBE_CLIENT_ID, process.env.YOUTUBE_CLIENT_SECRET, REDIRECT_URI);
const authUrl = oauth2.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent', // force la délivrance d'un refresh token
    scope: ['https://www.googleapis.com/auth/youtube.upload']
});

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (url.pathname !== '/oauth2callback') { res.writeHead(404); return res.end(); }

    const code = url.searchParams.get('code');
    if (!code) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Autorisation refusée ou code manquant.');
        console.error('Autorisation refusée :', url.searchParams.get('error'));
        return server.close();
    }

    try {
        const { tokens } = await oauth2.getToken(code);
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Autorisation réussie. Vous pouvez fermer cet onglet et revenir au terminal.');
        if (!tokens.refresh_token) {
            console.error("\nAucun refresh token reçu. Révoquez l'accès de l'app sur https://myaccount.google.com/permissions puis relancez le script.");
        } else {
            console.log('\n=== Ajoutez cette variable sur Render ===');
            console.log(`YOUTUBE_REFRESH_TOKEN=${tokens.refresh_token}\n`);
        }
    } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Erreur : ' + err.message);
        console.error('Échec de l’échange du code :', err.message);
    }
    server.close();
});

server.listen(PORT, '127.0.0.1', () => {
    console.log('Ouvrez ce lien dans votre navigateur et autorisez l’accès :\n');
    console.log(authUrl + '\n');
});

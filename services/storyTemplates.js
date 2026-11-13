// Gabarits HTML des histoires : la page de lecture (site) et le document source du PDF.
// Tout le texte provenant de l'IA ou de la base est échappé avant d'être injecté dans le HTML.

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

function paragraphs(text) {
    return String(text || '')
        .split(/\n+/)
        .map(p => p.trim())
        .filter(Boolean)
        .map(p => `<p>${esc(p)}</p>`)
        .join('');
}

// Demande à Cloudinary une version redimensionnée/optimisée de l'image (les autres URL restent inchangées)
function optimizeImage(url, transform) {
    if (!url) return '';
    if (url.includes('res.cloudinary.com') && url.includes('/upload/')) {
        return url.replace('/upload/', `/upload/${transform}/`);
    }
    return url;
}

// Nom de fichier propre pour le PDF téléchargé
function slugify(title) {
    const base = String(title || 'histoire')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60);
    return `Parabole-${base || 'histoire'}`;
}

// ==========================================
// PAGE D'UNE HISTOIRE (affichée sur le site)
// ==========================================
function renderStoryPage(story, siteUrl) {
    const id = String(story._id);
    const scenes = story.scenes || [];
    const cover = story.coverImageUrl || scenes[0]?.imageUrl || '';
    const hasAudio = scenes.length > 0 && scenes.every(s => s.audioUrl);
    const ogImage = optimizeImage(cover, 'w_1200,h_630,c_fill,q_auto,f_jpg');
    const description = `Une parabole moderne inspirée de ${story.verse}.`;

    const scenesHtml = scenes.map((s, i) => `
        <section class="story-scene" data-audio="${esc(s.audioUrl || '')}">
            <img src="${esc(optimizeImage(s.imageUrl, 'w_1000,q_auto,f_auto'))}" alt="Illustration de la scène ${i + 1}" width="1000" height="563" loading="lazy">
            <div class="scene-text">${paragraphs(s.texte)}</div>
        </section>`).join('');

    return `<!DOCTYPE html>
<html lang="fr">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${esc(story.title)} – Parabole</title>
    <meta name="description" content="${esc(description)}">
    <meta property="og:type" content="article">
    <meta property="og:title" content="${esc(story.title)} – Parabole">
    <meta property="og:description" content="${esc(description)}">
    <meta property="og:url" content="${esc(`${siteUrl}/histoire/${id}`)}">
    ${ogImage ? `<meta property="og:image" content="${esc(ogImage)}">` : ''}
    <link rel="stylesheet" href="/style.css">
    <link rel="stylesheet" href="/story.css">
</head>
<body>
    <header>
        <a href="/" class="logo">Parabole</a>
        <a href="/" class="link-suivi">← Toutes les histoires</a>
    </header>

    <main class="container story-page">
        <article>
            <div class="story-head">
                <h1>${esc(story.title)}</h1>
                <p class="story-verse">Inspiré de : ${esc(story.verse)}</p>
            </div>

            ${cover ? `<img class="story-cover" src="${esc(optimizeImage(cover, 'w_1200,q_auto,f_auto'))}" alt="Couverture de ${esc(story.title)}" width="1200" height="675">` : ''}

            <div class="story-actions">
                <button type="button" class="btn btn-primary" id="btn-read">🔊 Lire</button>
                <a class="btn btn-outline" id="btn-pdf" href="/histoire/${esc(id)}/pdf" download>⬇️ Télécharger le PDF</a>
            </div>

            <div class="reader hidden" id="reader" role="region" aria-label="Lecture à voix haute">
                <div class="reader-modes">
                    <label><input type="radio" name="voice" value="device" checked> 🔊 Voix de l'appareil</label>
                    <label><input type="radio" name="voice" value="ai" ${hasAudio ? '' : 'disabled'}> 🤖 Voix IA ${hasAudio ? '' : '(indisponible pour cette histoire)'}</label>
                </div>
                <div class="reader-controls">
                    <button type="button" class="btn btn-outline" id="rd-prev" aria-label="Scène précédente">⏮</button>
                    <button type="button" class="btn btn-primary" id="rd-play">▶ Lecture</button>
                    <button type="button" class="btn btn-outline" id="rd-stop" aria-label="Arrêter">⏹</button>
                    <button type="button" class="btn btn-outline" id="rd-next" aria-label="Scène suivante">⏭</button>
                    <label class="rd-speed" id="rd-speed-wrap">Vitesse
                        <select id="rd-speed">
                            <option value="0.8">Lente</option>
                            <option value="1" selected>Normale</option>
                            <option value="1.2">Rapide</option>
                            <option value="1.5">Très rapide</option>
                        </select>
                    </label>
                </div>
                <p class="reader-status" id="rd-status" aria-live="polite"></p>
            </div>

            <div class="story-body">${scenesHtml}</div>
        </article>

        <aside class="story-promo">
            <p>✨ Une nouvelle histoire, chaque jour sur <a href="/">Parabole</a>.</p>
        </aside>
    </main>

    <script src="/reader.js" defer></script>
</body>
</html>`;
}

// ==========================================
// DOCUMENT SOURCE DU PDF (A4, sans coupures)
// ==========================================
function renderPdfHtml(story, siteUrl) {
    const scenes = story.scenes || [];
    const cover = story.coverImageUrl || scenes[0]?.imageUrl || '';
    const img = (url) => esc(optimizeImage(url, 'w_1400,q_80,f_jpg'));

    const scenesHtml = scenes.map((s, i) => `
        <section class="scene">
            <img src="${img(s.imageUrl)}" alt="Illustration ${i + 1}">
            <div class="text">${paragraphs(s.texte)}</div>
        </section>`).join('');

    return `<!DOCTYPE html>
<html lang="fr">
<head>
    <meta charset="UTF-8">
    <title>${esc(story.title)}</title>
    <style>
        * { box-sizing: border-box; }
        html, body { margin: 0; padding: 0; }
        body { font-family: Georgia, 'Times New Roman', serif; color: #2b2b2b; font-size: 12.5pt; line-height: 1.55; }

        /* Couverture : une page entière (unités en mm, fiables à l'impression) */
        .cover {
            height: 250mm;
            display: flex; flex-direction: column; align-items: center; justify-content: center;
            text-align: center;
            break-after: page; page-break-after: always;
        }
        .cover h1 { font-size: 30pt; font-weight: normal; margin: 0 0 4mm; line-height: 1.2; color: #2C3E50; }
        .cover .verse { font-size: 12pt; color: #666; margin: 0 0 10mm; font-style: italic; }
        .cover img { width: 100%; max-height: 120mm; object-fit: cover; border-radius: 2mm; }
        .cover .site { margin-top: 12mm; font-size: 10pt; color: #666; font-family: Helvetica, Arial, sans-serif; }
        .cover .site a { color: #2980B9; text-decoration: none; }

        /* Chaque scène (image + texte) reste d'un seul tenant : jamais coupée par un saut de page */
        .scene { break-inside: avoid; page-break-inside: avoid; margin: 0 0 10mm; }
        .scene img { display: block; width: 100%; max-height: 100mm; object-fit: contain; border-radius: 2mm; margin: 0 0 4mm; }
        .scene p { margin: 0 0 3mm; text-align: justify; hyphens: auto; orphans: 3; widows: 3; }

        .outro {
            break-inside: avoid; page-break-inside: avoid;
            margin-top: 12mm; padding: 6mm; text-align: center;
            border: 0.3mm solid #cfd8dc; border-radius: 2mm;
            font-family: Helvetica, Arial, sans-serif; font-size: 11pt; color: #444;
        }
        .outro a { color: #2980B9; font-weight: bold; text-decoration: none; }
    </style>
</head>
<body>
    <section class="cover">
        <h1>${esc(story.title)}</h1>
        <p class="verse">Inspiré de : ${esc(story.verse)}</p>
        ${cover ? `<img src="${img(cover)}" alt="Couverture">` : ''}
        <p class="site">Parabole · <a href="${esc(siteUrl)}/">${esc(siteUrl)}/</a></p>
    </section>
    ${scenesHtml}
    <div class="outro">
        Une nouvelle histoire illustrée chaque jour, gratuitement :<br>
        <a href="${esc(siteUrl)}/">${esc(siteUrl)}/</a>
    </div>
</body>
</html>`;
}

module.exports = { renderStoryPage, renderPdfHtml, slugify, esc };

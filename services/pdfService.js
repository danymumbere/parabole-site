const puppeteer = require('puppeteer');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { renderPdfHtml } = require('./storyTemplates');

// Les PDF ne sont plus stockés sur Cloudinary : ils sont fabriqués à la demande à partir de l'histoire
// (texte + images permanentes) puis gardés dans un cache TEMPORAIRE du serveur (recréés au besoin).
const CACHE_DIR = path.join(os.tmpdir(), 'parabole-pdfs');
const MAX_CACHED_PDFS = parseInt(process.env.MAX_CACHED_PDFS || '30', 10);

// Un seul Chromium à la fois : l'offre gratuite de Render a très peu de RAM
let queue = Promise.resolve();

function footerTemplate(siteUrl) {
    return `<div style="width:100%; font-size:8px; font-family:Helvetica,Arial,sans-serif; color:#888; text-align:center;">
        Parabole — ${siteUrl}/ &nbsp;·&nbsp; <span class="pageNumber"></span> / <span class="totalPages"></span>
    </div>`;
}

async function buildPdf(story, filePath, siteUrl) {
    if (fs.existsSync(filePath)) return filePath; // fabriqué entre-temps par une requête précédente
    await fs.promises.mkdir(CACHE_DIR, { recursive: true });

    const browser = await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
        executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined
    });

    try {
        const page = await browser.newPage();
        await page.setContent(renderPdfHtml(story, siteUrl), { waitUntil: 'load', timeout: 60000 });

        // On s'assure que TOUTES les images sont chargées (ou en échec) avant d'imprimer
        await page.evaluate(() => Promise.all(Array.from(document.images).map(img =>
            img.complete ? null : new Promise(resolve => { img.onload = img.onerror = resolve; })
        )));
        await page.emulateMediaType('print');

        const tmpPath = `${filePath}.tmp`;
        await page.pdf({
            path: tmpPath,
            format: 'A4',
            printBackground: true,
            displayHeaderFooter: true,
            headerTemplate: '<span></span>',
            footerTemplate: footerTemplate(siteUrl),
            margin: { top: '16mm', bottom: '20mm', left: '16mm', right: '16mm' }
        });
        await fs.promises.rename(tmpPath, filePath); // le fichier n'apparaît que lorsqu'il est complet
    } finally {
        await browser.close().catch(() => {});
    }

    await pruneCache();
    return filePath;
}

async function pruneCache() {
    try {
        const files = (await fs.promises.readdir(CACHE_DIR)).filter(f => f.endsWith('.pdf'));
        const stats = await Promise.all(files.map(async f => ({
            f, t: (await fs.promises.stat(path.join(CACHE_DIR, f))).mtimeMs
        })));
        stats.sort((a, b) => b.t - a.t);
        for (const old of stats.slice(MAX_CACHED_PDFS)) {
            await fs.promises.unlink(path.join(CACHE_DIR, old.f)).catch(() => {});
        }
    } catch (e) { /* dossier absent : rien à faire */ }
}

// Retourne le chemin local du PDF de l'histoire (le fabrique si nécessaire)
function getStoryPdf(story, siteUrl) {
    const filePath = path.join(CACHE_DIR, `story-${story._id}.pdf`);
    if (fs.existsSync(filePath)) return Promise.resolve(filePath);

    const job = queue.then(() => buildPdf(story, filePath, siteUrl));
    queue = job.catch(() => {}); // une erreur ne bloque pas la file
    return job;
}

module.exports = { getStoryPdf };

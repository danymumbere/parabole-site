// Supprime de Cloudinary les anciens PDF (dossier parabole_pdfs) des histoires qui ont des scènes,
// car leur PDF est désormais généré à la demande. Les histoires SANS scènes sont ignorées (leur PDF est leur seule copie).
//   node scripts/cleanupOldPdfs.js            -> simulation (ne supprime rien)
//   node scripts/cleanupOldPdfs.js --apply    -> suppression réelle
require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/db');
require('../services/cloudService'); // configure cloudinary avec vos variables d'environnement
const cloudinary = require('cloudinary').v2;
const Story = require('../models/Story');

const APPLY = process.argv.includes('--apply');

function parseCloudinaryUrl(url) {
    const m = String(url).match(/\/(image|raw|video)\/upload\/(?:v\d+\/)?(.+)$/);
    if (!m) return null;
    const type = m[1];
    const path = decodeURIComponent(m[2]);
    // Pour les ressources "image" (les PDF en font partie), le public_id n'inclut pas l'extension
    const publicId = type === 'raw' ? path : path.replace(/\.[^./]+$/, '');
    return { type, publicId };
}

(async () => {
    await connectDB();
    if (mongoose.connection.readyState !== 1) await new Promise(r => mongoose.connection.once('open', r));

    const stories = await Story.find({ pdfUrl: { $exists: true, $ne: null }, 'scenes.0': { $exists: true } });
    console.log(`${stories.length} histoire(s) concernée(s). Mode : ${APPLY ? 'SUPPRESSION' : 'simulation'}`);

    for (const story of stories) {
        const info = parseCloudinaryUrl(story.pdfUrl);
        if (!info) { console.log(`- ${story.title} : URL non reconnue, ignorée (${story.pdfUrl})`); continue; }
        console.log(`- ${story.title} : ${info.type}/${info.publicId}`);
        if (!APPLY) continue;
        const res = await cloudinary.uploader.destroy(info.publicId, { resource_type: info.type, invalidate: true });
        console.log(`  → ${res.result}`);
        if (res.result === 'ok' || res.result === 'not found') {
            await Story.updateOne({ _id: story._id }, { $unset: { pdfUrl: 1 } });
        }
    }
    process.exit(0);
})().catch(err => { console.error(err); process.exit(1); });

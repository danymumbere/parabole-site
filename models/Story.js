const mongoose = require('mongoose');

// Une scène = un morceau de l'histoire + son illustration (URL Cloudinary PERMANENTE)
const sceneSchema = new mongoose.Schema({
    texte: { type: String, required: true },
    imageUrl: { type: String, required: true },
    audioUrl: { type: String },       // narration IA (MP3 sur Cloudinary)
    audioDuration: { type: Number }   // durée de la narration en secondes
}, { _id: false });

const storySchema = new mongoose.Schema({
    title: { type: String, required: true },
    verse: { type: String, required: true },
    // Ancien champ : PDF stocké sur Cloudinary (histoires publiées avant la mise à jour). N'est plus alimenté :
    // les PDF sont désormais fabriqués à la demande depuis la page de l'histoire.
    pdfUrl: { type: String },
    coverImageUrl: { type: String },
    scenes: { type: [sceneSchema], default: [] }, // Sert à la page de lecture, au PDF et à la vidéo
    youtubeId: { type: String },                  // identifiant de la vidéo sur la chaîne YouTube "Parabole"
    youtubePrivacy: { type: String },             // public | unlisted | private
    createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Story', storySchema);

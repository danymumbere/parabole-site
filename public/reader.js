// Lecture à voix haute d'une histoire : voix de l'appareil (Web Speech API) ou narration IA (MP3 déjà générés).
(function () {
    'use strict';

    const $ = (id) => document.getElementById(id);
    const btnRead = $('btn-read'), panel = $('reader'), btnPlay = $('rd-play'), btnStop = $('rd-stop');
    const btnPrev = $('rd-prev'), btnNext = $('rd-next'), speedSel = $('rd-speed'), speedWrap = $('rd-speed-wrap');
    const statusEl = $('rd-status'), pdfBtn = $('btn-pdf');
    const sections = Array.from(document.querySelectorAll('.story-scene'));

    // Retour visuel pendant la fabrication du PDF (première demande : quelques secondes)
    if (pdfBtn) {
        pdfBtn.addEventListener('click', () => {
            const label = pdfBtn.textContent;
            pdfBtn.textContent = '⏳ Préparation du PDF…';
            setTimeout(() => { pdfBtn.textContent = label; }, 10000);
        });
    }

    if (!btnRead || !sections.length) return;

    // Découpe en phrases : les voix des navigateurs (Chrome surtout) s'arrêtent sur les textes trop longs
    function splitSentences(text) {
        const flat = text.replace(/\s+/g, ' ').trim();
        const parts = flat.match(/[^.!?…]+[.!?…]+["»”’)]*\s*|[^.!?…]+$/g);
        return (parts || [flat]).map(s => s.trim()).filter(Boolean);
    }

    const scenes = sections.map(el => {
        const text = (el.querySelector('.scene-text')?.innerText || '').trim();
        return { el, sentences: splitSentences(text), audio: el.dataset.audio || '' };
    });

    const synth = 'speechSynthesis' in window ? window.speechSynthesis : null;
    const audio = new Audio();
    audio.preload = 'auto';
    const state = { scene: 0, sentence: 0, playing: false, started: false, run: 0 };

    if (!synth) {
        const deviceRadio = document.querySelector('input[name="voice"][value="device"]');
        const aiRadio = document.querySelector('input[name="voice"][value="ai"]:not(:disabled)');
        if (deviceRadio) deviceRadio.disabled = true;
        if (aiRadio) aiRadio.checked = true;
    }

    const mode = () => (document.querySelector('input[name="voice"]:checked') || {}).value || 'device';
    const setStatus = (msg) => { statusEl.textContent = msg || ''; };

    function pickVoice() {
        if (!synth) return null;
        const voices = synth.getVoices();
        return voices.find(v => /^fr[-_]FR$/i.test(v.lang)) || voices.find(v => /^fr/i.test(v.lang)) || null;
    }

    function setPlayLabel() {
        btnPlay.textContent = state.playing ? '⏸ Pause' : (state.started ? '▶ Reprendre' : '▶ Lecture');
    }

    function highlight(i) {
        scenes.forEach((s, k) => s.el.classList.toggle('is-reading', k === i));
        scenes[i].el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setStatus(`Scène ${i + 1} / ${scenes.length}`);
    }

    function clearHighlight() {
        scenes.forEach(s => s.el.classList.remove('is-reading'));
    }

    // Coupe toute sortie sonore en cours ; les anciens callbacks deviennent caducs (state.run change)
    function silence() {
        state.run++;
        if (synth) synth.cancel();
        audio.pause();
    }

    function resetAudio() {
        audio.removeAttribute('src');
        audio.load();
    }

    // ----- Voix de l'appareil -----
    function speakDevice() {
        if (!state.playing) return;
        const sentences = scenes[state.scene].sentences;
        if (state.sentence >= sentences.length) return nextScene();

        const run = ++state.run;
        const u = new SpeechSynthesisUtterance(sentences[state.sentence]);
        u.lang = 'fr-FR';
        const voice = pickVoice();
        if (voice) u.voice = voice;
        u.rate = parseFloat(speedSel.value) || 1;

        const advance = () => {
            if (run !== state.run || !state.playing) return;
            state.sentence++;
            speakDevice();
        };
        u.onend = advance;
        u.onerror = (e) => {
            if (run !== state.run) return;
            if (e.error === 'interrupted' || e.error === 'canceled') return;
            advance();
        };
        synth.speak(u);
    }

    // ----- Narration IA (MP3 générés à la publication) -----
    function playAi() {
        const run = ++state.run;
        audio.onended = () => { if (run === state.run && state.playing) nextScene(); };
        audio.onerror = () => {
            if (run !== state.run) return;
            state.playing = false;
            setPlayLabel();
            setStatus('Impossible de charger la narration IA.');
        };
        audio.src = scenes[state.scene].audio;
        audio.play().catch(() => {
            if (run !== state.run) return;
            state.playing = false;
            setPlayLabel();
            setStatus('Lecture bloquée par le navigateur : appuyez sur Lecture.');
        });
    }

    // ----- Enchaînement -----
    function startScene() {
        highlight(state.scene);
        if (mode() === 'ai') playAi(); else speakDevice();
    }

    function nextScene() {
        if (state.scene < scenes.length - 1) {
            state.scene++;
            state.sentence = 0;
            startScene();
        } else {
            state.playing = false;
            state.started = false;
            state.scene = 0;
            state.sentence = 0;
            clearHighlight();
            setPlayLabel();
            setStatus('Lecture terminée.');
        }
    }

    function play() {
        if (state.playing) return;
        if (mode() === 'device' && !synth) {
            setStatus("La voix de l'appareil n'est pas disponible sur ce navigateur.");
            return;
        }
        if (mode() === 'device' && synth && !pickVoice()) {
            setStatus('Aucune voix française détectée sur cet appareil : essayez la voix IA.');
        }
        const canResumeAi = mode() === 'ai' && state.started && audio.src && audio.paused && !audio.ended && audio.currentTime > 0;
        state.playing = true;
        if (canResumeAi) {
            audio.play().catch(() => {});
            highlight(state.scene);
        } else {
            startScene();
        }
        state.started = true;
        setPlayLabel();
    }

    function pause() {
        if (!state.playing) return;
        state.playing = false;
        if (mode() === 'ai') audio.pause(); else silence();
        setPlayLabel();
    }

    function stop() {
        silence();
        resetAudio();
        Object.assign(state, { scene: 0, sentence: 0, playing: false, started: false });
        clearHighlight();
        setStatus('');
        setPlayLabel();
    }

    function jump(delta) {
        const target = Math.min(scenes.length - 1, Math.max(0, state.scene + delta));
        const wasPlaying = state.playing;
        silence();
        resetAudio();
        state.scene = target;
        state.sentence = 0;
        state.started = true;
        highlight(target);
        if (wasPlaying) {
            state.playing = true;
            setTimeout(startScene, 80); // laisse le temps au cancel() d'aboutir (bug connu de Chrome)
        }
        setPlayLabel();
    }

    // ----- Événements -----
    btnRead.addEventListener('click', () => {
        const isHidden = panel.classList.contains('hidden');
        if (isHidden) {
            panel.classList.remove('hidden');
            panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } else {
            stop();
            panel.classList.add('hidden');
        }
    });
    btnPlay.addEventListener('click', () => { state.playing ? pause() : play(); });
    btnStop.addEventListener('click', stop);
    btnPrev.addEventListener('click', () => jump(-1));
    btnNext.addEventListener('click', () => jump(1));

    document.querySelectorAll('input[name="voice"]').forEach(radio => {
        radio.addEventListener('change', () => {
            stop();
            speedWrap.classList.toggle('hidden', mode() === 'ai'); // la vitesse ne s'applique qu'à la voix de l'appareil
        });
    });
    speedWrap.classList.toggle('hidden', mode() === 'ai');

    window.addEventListener('pagehide', silence);
})();

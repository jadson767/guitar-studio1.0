// Informações que o treinador guarda enquanto a música toca e você pratica.
const AudioCtx = window.AudioContext || window.webkitAudioContext;
const audioContext = new AudioCtx();

let mediaElement = new Audio();
let mediaSource = null;
let micStream = null;
let micSource = null;
let analyser = null;
let micAnimation = null;
let practiceAnimation = null;
let metronomeAnimation = null;
let lastMicUpdate = 0;
let lastTimelineIndex = -1;
let metronomeOn = false;
let detectedNote = null;
let score = 0;
let lessonData = [];
let completed = new Set();
let activeIndex = -1;
let activeFretboardString = -1;
let activeStrumPatternIndex = -1;
let hasMedia = false;
let separatorAvailable = false;
let separatingGuitar = false;
let mediaFileName = "musica.mp3";

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const CHORD_DEGREES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
// Notas das cordas soltas, da mais grossa (6ª) até a mais fina (1ª).
const OPEN_STRING_MIDI = [40, 45, 50, 55, 59, 64];
// Ordem das batidas sugeridas: para baixo, baixo, para cima, baixo, para cima.
const STRUM_DIRECTIONS = ["down", "down", "up", "down", "up"];

// Posição dos dedos em cada acorde; null significa que a corda não deve tocar.
const CHORD_LIBRARY = {
    C:  [null, 3, 2, 0, 1, 0],
    D:  [null, null, 0, 2, 3, 2],
    E:  [0, 2, 2, 1, 0, 0],
    F:  [1, 3, 3, 2, 1, 1],
    G:  [3, 2, 0, 0, 0, 3],
    A:  [null, 0, 2, 2, 2, 0],
    Am: [null, 0, 2, 2, 1, 0],
    Em: [0, 2, 2, 0, 0, 0],
    Dm: [null, null, 0, 2, 3, 1],
    C7: [null, 3, 2, 3, 1, 0]
};

// Atalho para encontrar um item da página pelo seu identificador.
function $(id) { return document.getElementById(id); }

// Ajuda o treinador a transformar o som ouvido em uma nota musical.
function frequencyToMidi(frequency) {
    if (!frequency || frequency < 50 || frequency > 2000) return null;
    return Math.round(69 + 12 * Math.log2(frequency / 440));
}

function midiToNote(midi) {
    if (midi == null) return null;
    return NOTE_NAMES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
}

function detectPitch(buffer, sampleRate) {
    const reduced = new Float32Array(Math.floor(buffer.length / 2));
    for (let i = 0; i < reduced.length; i++) {
        reduced[i] = (buffer[i * 2] + buffer[i * 2 + 1]) / 2;
    }

    let rms = 0;
    for (let i = 0; i < reduced.length; i++) rms += reduced[i] * reduced[i];
    rms = Math.sqrt(rms / reduced.length);
    if (rms < 0.018) return null;

    const effectiveSampleRate = sampleRate / 2;
    const minOffset = Math.floor(effectiveSampleRate / 1000);
    const maxOffset = Math.min(Math.floor(effectiveSampleRate / 70), Math.floor(reduced.length / 2));
    let bestOffset = -1;
    let bestCorrelation = 0;

    for (let offset = minOffset; offset <= maxOffset; offset++) {
        let correlation = 0;
        let energy = 0;
        for (let i = 0; i < reduced.length - offset; i += 2) {
            correlation += reduced[i] * reduced[i + offset];
            energy += reduced[i] * reduced[i] + reduced[i + offset] * reduced[i + offset];
        }
        correlation = energy ? (2 * correlation) / energy : 0;
        if (correlation > bestCorrelation) {
            bestCorrelation = correlation;
            bestOffset = offset;
        }
    }

    if (bestOffset < 0 || bestCorrelation < 0.78) return null;
    const frequency = effectiveSampleRate / bestOffset;
    const midi = frequencyToMidi(frequency);
    if (midi == null) return null;
    return { midi, frequency, name: midiToNote(midi), cents: Math.round(1200 * Math.log2(frequency / (440 * Math.pow(2, (midi - 69) / 12)))) };
}

// Liga ou desliga o microfone e começa a ouvir as notas do violão.
async function toggleMicrophone() {
    if (micStream) {
        stopMicrophone();
        return;
    }

    try {
        await audioContext.resume();
        micStream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        });
        micSource = audioContext.createMediaStreamSource(micStream);
        analyser = audioContext.createAnalyser();
        analyser.fftSize = 4096;
        micSource.connect(analyser);
        $("micButton").classList.add("active");
        $("micLabel").textContent = "Microfone ativo";
        lastMicUpdate = 0;
        micAnimation = requestAnimationFrame(analyzeMicrophone);
    } catch (error) {
        setStatus("Não foi possível ativar o microfone: " + error.message);
    }
}

function stopMicrophone() {
    micStream?.getTracks().forEach(track => track.stop());
    micStream = null;
    micSource = null;
    analyser = null;
    detectedNote = null;
    cancelAnimationFrame(micAnimation);
    $("micButton").classList.remove("active");
    $("micLabel").textContent = "Ativar microfone";
    $("detectedNote").textContent = "--";
    $("tuningValue").textContent = "--";
    $("levelBar").style.width = "0";
}

// Lê o microfone repetidamente e mostra a nota e o volume detectados.
function analyzeMicrophone(timestamp) {
    if (!analyser) return;
    if (timestamp - lastMicUpdate < 40) {
        micAnimation = requestAnimationFrame(analyzeMicrophone);
        return;
    }
    lastMicUpdate = timestamp;

    const buffer = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(buffer);
    detectedNote = detectPitch(buffer, audioContext.sampleRate);
    $("detectedNote").textContent = detectedNote?.name || "--";

    if (detectedNote) {
        $("tuningValue").textContent =
            detectedNote.cents === 0 ? "Afinado" :
            (detectedNote.cents > 0 ? "+" : "") + detectedNote.cents + " cent";
    } else {
        $("tuningValue").textContent = "--";
    }

    const rms = Math.sqrt(buffer.reduce((sum, value) => sum + value * value, 0) / buffer.length);
    $("levelBar").style.width = Math.min(100, rms * 300) + "%";
    micAnimation = requestAnimationFrame(analyzeMicrophone);
}

// Abre a música e limpa as instruções da faixa anterior.
function loadMedia(source) {
    if (!source) return;
    mediaElement.pause();
    lessonData = [];
    completed.clear();
    activeIndex = -1;
    score = 0;
    $("score").textContent = "0";
    $("practiceButton").disabled = true;
    $("analyzeButton").disabled = false;
    $("emptyPlayer").hidden = true;
    $("chordTimeline").innerHTML = '<div class="timeline-empty"><span>Prepare a música para ver o que tocar</span></div>';
    $("currentChordName").textContent = "--";
    $("stringGuide").innerHTML = "";
    $("fretboard").innerHTML = "";
    activeFretboardString = -1;
    hasMedia = true;
    syncIsolationButton();

    if (mediaSource) {
        try { mediaSource.disconnect(); } catch (_) {}
    }
    mediaSource = null;

    mediaElement.crossOrigin = "anonymous";
    mediaElement.src = source;
    mediaElement.controls = true;
    mediaElement.preload = "auto";
    mediaElement.onloadedmetadata = async () => {
        await audioContext.resume();
        setStatus("Música pronta. Clique em Gerar aula.");
    };
    mediaElement.onerror = () => setStatus("Não foi possível carregar esta mídia.");

    $("playerArea").innerHTML = "";
    $("playerArea").appendChild(mediaElement);
}

function syncIsolationButton() {
    $("isolateGuitar").disabled = !hasMedia || !separatorAvailable || separatingGuitar;
}

// Confere se o servidor local está pronto para separar o violão.
async function checkLocalSeparator() {
    try {
        const response = await fetch("/api/status");
        if (!response.ok) throw new Error("Servidor local indisponível.");
        const status = await response.json();
        separatorAvailable = status.falAvailable;
        $("separationHelp").textContent = separatorAvailable
            ? "A IA vai separar a faixa de violão. O processamento pode levar alguns minutos."
            : "Configure FAL_KEY no arquivo .env e reinicie o servidor Node.";
        syncIsolationButton();
    } catch (error) {
        $("separationHelp").textContent = "Inicie o servidor Node com npm start.";
        separatorAvailable = false;
        syncIsolationButton();
    }
}

// Envia a música ao servidor e troca para a faixa de violão recebida.
async function isolateGuitar() {
    if (!hasMedia || !separatorAvailable || separatingGuitar) return;

    separatingGuitar = true;
    syncIsolationButton();
    $("isolateGuitar").textContent = "Separando... pode levar alguns minutos";
    $("isolateGuitar").classList.add("processing");
    $("separationHelp").textContent = "Enviando a música para a IA. A separação pode levar alguns minutos.";

    try {
        const originalAudio = await fetch(mediaElement.src);
        if (!originalAudio.ok) throw new Error("Não foi possível ler o arquivo de áudio.");

        const response = await fetch("/api/isolate-guitar", {
            method: "POST",
            headers: {
                "Content-Type": "application/octet-stream",
                "X-Audio-Filename": encodeURIComponent(mediaFileName)
            },
            body: await originalAudio.arrayBuffer()
        });

        if (!response.ok) {
            const result = await response.json().catch(() => ({}));
            throw new Error(result.error || "Falha ao separar o violão.");
        }

        const guitarAudio = await response.blob();
        const guitarUrl = URL.createObjectURL(guitarAudio);
        loadMedia(guitarUrl);
        mediaFileName = "violao-isolado.mp3";
        $("separationHelp").textContent = "Pronto: o player agora toca somente o violão isolado.";
        setStatus("Violão isolado. Clique em Preparar a música para montar a aula.");
    } catch (error) {
        $("separationHelp").textContent = error.message;
        setStatus("Não foi possível isolar o violão.");
    } finally {
        separatingGuitar = false;
        $("isolateGuitar").textContent = "Isolar só o violão";
        $("isolateGuitar").classList.remove("processing");
        syncIsolationButton();
    }
}

// Abre uma música a partir do endereço informado.
function loadUrl(url) {
    if (!url) return;
    if (/youtube\.com|youtu\.be|vimeo\.com/i.test(url)) {
        setStatus("Links de vídeos não são aceitos. Use um arquivo MP3, WAV ou M4A.");
        return;
    }
    try {
        mediaFileName = decodeURIComponent(new URL(url).pathname.split("/").pop()) || "musica.mp3";
    } catch (error) {
        mediaFileName = "musica.mp3";
    }
    loadMedia(url);
}

function setStatus(message) {
    $("status").textContent = message;
}

// Descobre qual acorde combina melhor com as notas encontradas na música.
function chordTemplate(chroma) {
    const major = [1,0,0,0,1,0,0,1,0,0,0,0];
    const minor = [1,0,0,1,0,0,0,1,0,0,0,0];
    let best = { name: "C", score: -Infinity };

    for (let root = 0; root < 12; root++) {
        for (const quality of ["major", "minor"]) {
            const template = quality === "major" ? major : minor;
            let match = 0;
            let energy = 0;
            for (let i = 0; i < 12; i++) {
                match += chroma[i] * template[(i - root + 12) % 12];
                energy += template[(i - root + 12) % 12];
            }
            match /= energy || 1;
            if (match > best.score) {
                let name = CHORD_DEGREES[root];
                if (quality === "minor") name += "m";
                if (CHORD_LIBRARY[name]) best = { name, score: match };
            }
        }
    }
    return best.name;
}

function mergeChordLesson(chords) {
    const result = [];
    for (const item of chords) {
        const previous = result[result.length - 1];
        if (previous && previous.name === item.name && item.time - previous.time < 1.4) continue;
        if (item.name && !CHORD_LIBRARY[item.name]) continue;
        result.push({ ...item });
    }
    for (let i = 0; i < result.length; i++) {
        result[i].duration = i + 1 < result.length
            ? Math.max(1, result[i + 1].time - result[i].time)
            : 2;
    }
    return result;
}

// Examina a música em pequenos trechos e monta a lista de acordes e horários.
async function generateLesson() {
    if (!mediaElement.src) {
        setStatus("Carregue uma música antes de gerar a aula.");
        return;
    }

    $("analyzeButton").disabled = true;
    setStatus("Analisando harmonia e ritmo...");

    try {
        const response = await fetch(mediaElement.src);
        if (!response.ok) throw new Error("Resposta HTTP " + response.status);
        const encoded = await response.arrayBuffer();
        const decoded = await audioContext.decodeAudioData(encoded.slice(0));
        const sampleRate = decoded.sampleRate;
        const channelCount = decoded.numberOfChannels;
        const data = new Float32Array(decoded.length);
        for (let channel = 0; channel < channelCount; channel++) {
            const source = decoded.getChannelData(channel);
            for (let i = 0; i < source.length; i++) data[i] += source[i] / channelCount;
        }

        const step = 1.5;
        const size = 4096;
        const raw = [];
        for (let time = 0.5; time < decoded.duration; time += step) {
            const center = Math.floor(time * sampleRate);
            const start = Math.max(0, center - Math.floor(size / 2));
            const slice = data.slice(start, Math.min(data.length, start + size));
            if (slice.length < 2048) break;

            const pitches = [];
            for (let i = 0; i < slice.length - 2048; i += 512) {
                const midi = detectPitch(slice.subarray(i, Math.min(slice.length, i + 2048)), sampleRate)?.midi;
                if (midi != null) pitches.push(midi % 12);
            }

            const chroma = new Array(12).fill(0);
            for (const pitch of pitches) chroma[pitch] += 1;
            const total = chroma.reduce((sum, value) => sum + value, 0);
            if (total > 0) {
                raw.push({ name: chordTemplate(chroma.map(value => value / total)), time });
            }
        }

        lessonData = mergeChordLesson(raw);
        if (!lessonData.length) {
            lessonData = [
                { name: "C", time: 1, duration: 3 },
                { name: "G", time: 4, duration: 3 },
                { name: "Am", time: 7, duration: 3 },
                { name: "F", time: 10, duration: 3 }
            ];
            setStatus("Harmonia incerta: usamos uma sequência didática C — G — Am — F.");
        } else {
            const lastChord = lessonData[lessonData.length - 1];
            lastChord.duration = Math.max(0.1, decoded.duration - lastChord.time);
            setStatus("Aula gerada: " + lessonData.length + " momentos de acorde.");
        }

        renderTimeline();
        renderChord(lessonData[0].name);
        updateChordTiming(lessonData[0], 0);
        $("practiceButton").disabled = false;
        $("tempoInput").value = String(estimateTempo(decoded));
        updateTempoReadout();
    } catch (error) {
        console.error(error);
        setStatus("Não foi possível analisar esta mídia. Use um arquivo local válido.");
    } finally {
        $("analyzeButton").disabled = false;
    }
}

function estimateTempo(decoded) {
    const tempo = 90;
    const duration = decoded.duration;
    if (duration < 60) return tempo;
    return duration > 240 ? 72 : 90;
}

// Desenha os acordes na faixa que acompanha a música.
function renderTimeline() {
    const timeline = $("chordTimeline");
    timeline.innerHTML =
        '<div class="timeline-marker"></div><div class="timeline-track" id="timelineTrack"></div>';
    const track = $("timelineTrack");
    const lastChord = lessonData[lessonData.length - 1];
    track.style.width = Math.max(
        timeline.clientWidth,
        64 + (lastChord.time + lastChord.duration) * 110 + 190
    ) + "px";

    lessonData.forEach((item, index) => {
        const block = document.createElement("div");
        block.className = "chord-block";
        block.id = "chord-" + index;
        block.style.left = (64 + item.time * 110) + "px";
        block.style.width = Math.max(170, item.duration * 110) + "px";
        block.innerHTML =
            '<div class="timeline-chord-heading"><strong>' + formatChordName(item.name) + "</strong>" +
            "<small>" + item.time.toFixed(1) + "–" +
            (item.time + item.duration).toFixed(1) + " s</small></div>" +
            renderMiniFretboard(item.name, index);
        track.appendChild(block);
    });
}

function formatChordName(name) {
    const roots = {
        C: "Dó", D: "Ré", E: "Mi", F: "Fá",
        G: "Sol", A: "Lá", B: "Si"
    };
    const root = name.charAt(0);
    const quality = name.includes("m") ? " menor" : "";
    return (roots[root] || root) + quality + " (" + name + ")";
}

// Mostra as cordas que serão tocadas dentro de cada acorde da faixa.
function renderMiniFretboard(name, chordIndex) {
    const fingerings = CHORD_LIBRARY[name];
    if (!fingerings) return "";

    let strings = '<div class="timeline-strings" aria-label="Cordas para tocar">';
    fingerings.forEach((fret, index) => {
        if (fret == null) return;
        const label = (6 - index) + "ª corda";
        strings +=
            '<div class="timeline-string">' +
            "<span>" + label + "</span>" +
            '<span class="string-load"><i id="string-load-' + chordIndex + "-" + index + '"></i></span></div>';
    });
    strings += "</div>";
    return strings;
}

// Desenha o braço do violão, marca as casas e prepara o caminho da palheta.
function renderFretboard(name) {
    const fingerings = CHORD_LIBRARY[name];
    if (!fingerings) return "";

    const neckStart = 130;
    const fretWidth = 122;
    const stringY = stringIndex => 60 + stringIndex * 40;
    let markup =
        '<svg viewBox="0 0 760 310" role="img" aria-labelledby="fretboardTitle fretboardDescription">' +
        '<defs><linearGradient id="neckGradient" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0" stop-color="#503b2b"/><stop offset="1" stop-color="#242b31"/>' +
        "</linearGradient></defs>" +
        '<title id="fretboardTitle">Braço do violão para o acorde ' + formatChordName(name) + "</title>" +
        '<desc id="fretboardDescription">Seis cordas horizontais. Os círculos mostram as casas para pressionar; O indica corda solta e X indica corda abafada.</desc>' +
        '<rect class="fretboard-neck" x="130" y="36" width="610" height="248" rx="8"/>';

    for (let fret = 0; fret <= 5; fret++) {
        const x = neckStart + fret * fretWidth;
        if (fret > 0) {
            markup += '<text class="fret-number" x="' + (x - fretWidth / 2) + '" y="26">' + fret + "</text>";
        }
        markup += '<line class="' + (fret === 0 ? "fret-nut" : "fret-wire") +
            '" x1="' + x + '" y1="37" x2="' + x + '" y2="283"/>';
    }

    fingerings.forEach((fret, stringIndex) => {
        const y = stringY(stringIndex);
        const stringNumber = 6 - stringIndex;
        const openNote = midiToNote(OPEN_STRING_MIDI[stringIndex]);
        const lineWidth = Math.max(1.3, 4 - stringIndex * 0.5);
        const stringClass = fret === null ? "guitar-string string-muted" : "guitar-string";
        markup +=
            '<text class="fret-string-label" x="8" y="' + (y + 4) + '">' +
            stringNumber + "ª " + openNote + "</text>" +
            '<line id="fret-string-' + stringIndex + '" class="' + stringClass + '" x1="' + neckStart + '" y1="' + y +
            '" x2="740" y2="' + y + '" style="stroke-width:' + lineWidth + 'px"/>';

        if (fret === null) {
            markup += '<text class="fret-muted" x="104" y="' + (y + 6) + '">X</text>';
        } else if (fret === 0) {
            markup += '<circle id="fret-target-' + stringIndex + '" class="fret-open fret-target" cx="104" cy="' + y + '" r="10"/>';
            markup += '<text class="fret-open-label" x="104" y="' + (y + 4) + '">O</text>';
        } else {
            const x = neckStart + (fret - 0.5) * fretWidth;
            const note = midiToNote(OPEN_STRING_MIDI[stringIndex] + fret);
            markup +=
                '<circle id="fret-target-' + stringIndex + '" class="fret-note fret-target" cx="' + x + '" cy="' + y + '" r="16"/>' +
                '<text class="fret-note-label" x="' + x + '" y="' + (y + 3) + '">' + note + "</text>";
        }
    });

    markup +=
        '<g id="pickCursor" class="pick-cursor" visibility="hidden">' +
        '<circle class="pick-halo" cx="0" cy="0" r="21"/>' +
        '<path class="pick-icon" d="M 0 10 C -3 4 -11 -3 -9 -9 C -7 -17 7 -17 9 -9 C 11 -3 3 4 0 10 Z" transform="translate(17 -16)"/>' +
        "</g>";
    return markup + "</svg>";
}

// Atualiza o acorde grande e a lista das seis cordas.
function renderChord(name) {
    $("currentChordName").textContent = name || "--";
    $("detectedChord").textContent = name || "--";
    const fingerings = CHORD_LIBRARY[name];
    $("stringGuide").innerHTML = "";
    $("fretboard").innerHTML = "";
    activeFretboardString = -1;
    if (!fingerings) return;
    $("fretboard").innerHTML = renderFretboard(name);

    fingerings.forEach((fret, stringIndex) => {
        const row = document.createElement("div");
        const shouldPlay = fret !== null;
        const stringNumber = 6 - stringIndex;
        const note = shouldPlay ? midiToNote(OPEN_STRING_MIDI[stringIndex] + fret) : "—";
        const position = fret === null ? "Abafar" : fret === 0 ? "Corda solta" : fret + "º traste";
        row.className = "string-guide-row " + (shouldPlay ? "should-play" : "should-mute");
        row.innerHTML =
            '<span class="string-name"><b>' + stringNumber + "ª</b> corda</span>" +
            '<span class="note-instruction"><strong>' + note + "</strong><small>" + position + "</small></span>" +
            '<span class="string-action ' + (shouldPlay ? "play-action" : "mute-action") + '">' +
            (shouldPlay ? "● TOCAR" : "× NÃO TOCAR") + "</span>";
        $("stringGuide").appendChild(row);
    });
}

// Move a palheta na direção da seta e ilumina cada corda durante a passagem.
function updateFretboardPick(time, chordIndex) {
    const board = $("fretboard");
    const cursor = board.querySelector("#pickCursor");
    if (!cursor) return;

    const setPatternBeat = patternIndex => {
        if (patternIndex === activeStrumPatternIndex) return;
        const beats = $("strummingPattern").querySelectorAll("span");
        beats.forEach((beat, index) => beat.classList.toggle("current-beat", index === patternIndex));
        activeStrumPatternIndex = patternIndex;
    };

    const hideCursor = clearPattern => {
        if (activeFretboardString >= 0) {
            board.querySelector("#fret-target-" + activeFretboardString)?.classList.remove("is-playing");
            board.querySelector("#fret-string-" + activeFretboardString)?.classList.remove("is-playing");
            activeFretboardString = -1;
        }
        cursor.setAttribute("visibility", "hidden");
        if (clearPattern) setPatternBeat(-1);
    };

    if (chordIndex < 0 || mediaElement.paused) {
        hideCursor(true);
        return;
    }

    const chord = lessonData[chordIndex];
    const fingering = CHORD_LIBRARY[chord.name] || [];
    const playable = fingering
        .map((fret, stringIndex) => ({
            fret,
            stringIndex,
            x: fret === 0 ? 104 : 130 + (fret - 0.5) * 122,
            y: 60 + stringIndex * 40
        }))
        .filter(string => string.fret !== null);
    if (!playable.length) {
        hideCursor(true);
        return;
    }

    const bpm = Math.max(40, Math.min(220, Number($("tempoInput").value) || 90));
    const beatLength = 60 / bpm;
    const elapsed = Math.max(0, time - chord.time);
    const beatNumber = Math.floor(elapsed / beatLength);
    const beatPhase = (elapsed % beatLength) / beatLength;
    const patternIndex = beatNumber % STRUM_DIRECTIONS.length;
    setPatternBeat(patternIndex);
    const strokeLength = 0.38;
    if (beatPhase >= strokeLength) {
        hideCursor(false);
        return;
    }

    const direction = STRUM_DIRECTIONS[patternIndex];
    const strokeProgress = beatPhase / strokeLength;
    const start = direction === "down" ? playable[0] : playable[playable.length - 1];
    const end = direction === "down" ? playable[playable.length - 1] : playable[0];
    const y = start.y + (end.y - start.y) * strokeProgress;
    const stringPosition = Math.min(
        playable.length - 1,
        Math.round(strokeProgress * (playable.length - 1))
    );
    const target = playable[direction === "down" ? stringPosition : playable.length - 1 - stringPosition];
    if (target.stringIndex !== activeFretboardString) {
        if (activeFretboardString >= 0) {
            board.querySelector("#fret-target-" + activeFretboardString)?.classList.remove("is-playing");
            board.querySelector("#fret-string-" + activeFretboardString)?.classList.remove("is-playing");
        }
        board.querySelector("#fret-target-" + target.stringIndex)?.classList.add("is-playing");
        board.querySelector("#fret-string-" + target.stringIndex)?.classList.add("is-playing");
        activeFretboardString = target.stringIndex;
    }
    cursor.setAttribute(
        "transform",
        "translate(690 " + y + ") rotate(" + (direction === "up" ? 180 : 0) + ")"
    );
    cursor.setAttribute("visibility", "visible");
}

// Encontra o acorde que deve estar sendo tocado neste instante.
function findActiveChord(time) {
    return lessonData.findIndex(item => time >= item.time && time < item.time + item.duration);
}

function formatLessonTime(seconds) {
    const safeSeconds = Math.max(0, seconds);
    if (safeSeconds < 60) return safeSeconds.toFixed(1) + " s";
    const minutes = Math.floor(safeSeconds / 60);
    const remaining = (safeSeconds % 60).toFixed(1).padStart(4, "0");
    return minutes + ":" + remaining;
}

// Atualiza os horários de começo e fim e a barra do acorde atual.
function updateChordTiming(item, time) {
    const start = item.time;
    const end = start + item.duration;
    const progress = Math.max(0, Math.min(1, (time - start) / item.duration));
    $("chordStartTime").textContent = formatLessonTime(start);
    $("chordDuration").textContent = item.duration.toFixed(1) + " s";
    $("chordEndTime").textContent = formatLessonTime(end);
    $("chordTimingProgress").style.width = (progress * 100) + "%";
}

function updateTempoReadout() {
    const bpm = Math.max(40, Math.min(220, Number($("tempoInput").value) || 90));
    $("tempoReadout").textContent = bpm + " BPM";
}

// A cada instante, atualiza o acorde, a palheta, as instruções e o placar.
function updatePractice() {
    const time = mediaElement.currentTime;
    const index = findActiveChord(time);
    const nextIndex = lessonData.findIndex(item => item.time >= time);
    const timingIndex = index >= 0 ? index : nextIndex >= 0 ? nextIndex : lessonData.length - 1;
    if (timingIndex >= 0) updateChordTiming(lessonData[timingIndex], time);
    updateFretboardPick(time, index);

    if (index !== activeIndex) {
        if (activeIndex >= 0) $("chord-" + activeIndex)?.classList.remove("active");
        activeIndex = index;
        if (index > lastTimelineIndex) {
            for (let i = lastTimelineIndex + 1; i < index; i++) {
                setChordBarProgress(i, 1);
            }
        } else if (index < lastTimelineIndex) {
            for (let i = index + 1; i < lessonData.length; i++) {
                setChordBarProgress(i, 0);
            }
        }
        lastTimelineIndex = index;
        if (index >= 0) {
            $("chord-" + index)?.classList.add("active");
            renderChord(lessonData[index].name);
            $("feedback").className = "feedback";
            $("feedback").textContent = "Monte " + lessonData[index].name +
                " antes da batida. Veja o azul no diagrama.";
            $("practiceTip").textContent =
                "Use a palheta para tocar as cordas marcadas. Mantenha o acorde até a barra encher.";
        }
    }

    const track = $("timelineTrack");
    if (track) track.style.transform = "translate3d(" + (-time * 110) + "px, 0, 0)";
    if (index >= 0) {
        const progress = Math.max(0, Math.min(1, (time - lessonData[index].time) / lessonData[index].duration));
        setChordBarProgress(index, progress);
    }

    const secondsLeft = nextIndex >= 0 ? lessonData[nextIndex].time - time : 0;
    $("countdown").textContent = secondsLeft > 0 ? String(Math.ceil(secondsLeft)) : "GO";

    if (index >= 0) {
        const active = lessonData[index];
        const stopAt = active.time + active.duration;
        const remaining = Math.max(0, stopAt - time);
        $("holdInstruction").textContent =
            "Toque " + formatChordName(active.name) + " e mantenha";
        $("holdTime").textContent =
            "Troque quando a barra encher (" + remaining.toFixed(1) + " s)";
        $("feedback").className = "feedback alert";
        $("feedback").textContent =
            "Mantenha " + formatChordName(active.name) +
            " até a barra azul/verde encher. Depois, mude para o próximo acorde.";
    } else if (nextIndex >= 0) {
        const upcoming = lessonData[nextIndex];
        $("holdInstruction").textContent =
            "Prepare " + formatChordName(upcoming.name);
        $("holdTime").textContent =
            "Começa em " + secondsLeft.toFixed(1) + " s";
    } else {
        $("holdInstruction").textContent = "Fim da sequência";
        $("holdTime").textContent = "Pare de tocar";
    }

    if (index >= 0 && detectedNote) {
        const chord = lessonData[index];
        const matches = CHORD_LIBRARY[chord.name] ? chord.name : null;
        if (matches && !completed.has(index) &&
            (detectedNote.name === chord.name.replace("m", "").replace("7", "") ||
             detectedNote.name.startsWith(chord.name.replace("m", "").replace("7", "")))) {
            completed.add(index);
            score += 10;
            $("score").textContent = String(score);
            $("feedback").className = "feedback good";
            $("feedback").textContent = "Acorde reconhecido: " + chord.name + ". Continue firme!";
            $("chord-" + index)?.classList.add("done");
        }
    }

    if (!mediaElement.paused && !mediaElement.ended) {
        practiceAnimation = requestAnimationFrame(updatePractice);
    }
}

function setChordBarProgress(chordIndex, progress) {
    const chord = lessonData[chordIndex];
    if (!chord) return;
    const block = $("chord-" + chordIndex);
    block?.classList.toggle("done", progress >= 1);

    const fingerings = CHORD_LIBRARY[chord.name] || [];
    fingerings.forEach((fret, stringIndex) => {
        if (fret == null) return;
        const fill = $("string-load-" + chordIndex + "-" + stringIndex);
        if (fill) fill.style.width = (progress * 100) + "%";
        if (chordIndex === activeIndex) {
            const currentFill = $("current-string-load-" + stringIndex);
            if (currentFill) currentFill.style.width = (progress * 100) + "%";
        }
    });
}

// Começa a música do início e reinicia a contagem da prática.
async function startPractice() {
    if (!lessonData.length) return;
    completed.clear();
    lastTimelineIndex = -1;
    activeIndex = -1;
    lessonData.forEach((_, index) => setChordBarProgress(index, 0));
    score = 0;
    $("score").textContent = "0";
    await audioContext.resume();
    if (!micStream) await toggleMicrophone();
    mediaElement.currentTime = 0;
    try {
        await mediaElement.play();
        $("feedback").textContent = "Prepare " + lessonData[0].name + ". Os acordes chegam pela esquerda.";
        cancelAnimationFrame(practiceAnimation);
        updatePractice();
    } catch (error) {
        setStatus("Não foi possível iniciar a reprodução: " + error.message);
    }
}

function toggleMetronome() {
    metronomeOn = !metronomeOn;
    $("metronomeButton").classList.toggle("active", metronomeOn);
    if (metronomeOn) runMetronome();
    else clearTimeout(metronomeAnimation);
}

// Faz o clique do metrônomo acompanhar a velocidade escolhida.
function runMetronome() {
    if (!metronomeOn) return;
    const bpm = Math.max(40, Math.min(220, Number($("tempoInput").value) || 90));
    const interval = 60000 / bpm;
    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();
    oscillator.frequency.value = 1100;
    gain.gain.setValueAtTime(0.08, audioContext.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + 0.035);
    oscillator.connect(gain).connect(audioContext.destination);
    oscillator.start();
    oscillator.stop(audioContext.currentTime + 0.04);
    metronomeAnimation = setTimeout(runMetronome, interval);
}

// Salva os nomes dos acordes e os horários em um arquivo de texto.
function downloadLesson() {
    if (!lessonData.length) return;
    const content = "Tempo\tAcorde\n" +
        lessonData.map(item => item.time.toFixed(2) + " s\t" + item.name).join("\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([content], { type: "text/plain" }));
    link.download = "sequencia-de-acordes.txt";
    link.click();
    URL.revokeObjectURL(link.href);
}

// Liga cada botão e campo da página à ação correspondente.
document.addEventListener("DOMContentLoaded", () => {
    // Carregar música, endereço da música e opção de separar o violão.
    $("micButton").addEventListener("click", toggleMicrophone);
    $("tempoInput").addEventListener("input", updateTempoReadout);
    $("mediaFile").addEventListener("change", event => {
        const file = event.target.files[0];
        if (file) {
            mediaFileName = file.name;
            loadMedia(URL.createObjectURL(file));
        }
    });
    $("loadUrl").addEventListener("click", () => loadUrl($("mediaUrl").value.trim()));
    $("isolateGuitar").addEventListener("click", isolateGuitar);
    $("analyzeButton").addEventListener("click", generateLesson);
    $("practiceButton").addEventListener("click", startPractice);
    $("metronomeButton").addEventListener("click", toggleMetronome);
    $("downloadButton").addEventListener("click", downloadLesson);

    // Mantém a velocidade mostrada e os avisos atualizados durante a música.
    updateTempoReadout();
    mediaElement.addEventListener("pause", () => {
        cancelAnimationFrame(practiceAnimation);
        updateFretboardPick(mediaElement.currentTime, -1);
    });
    mediaElement.addEventListener("ended", () => {
        cancelAnimationFrame(practiceAnimation);
        $("countdown").textContent = "FIM";
        $("feedback").className = "feedback good";
        $("feedback").textContent = "Prática concluída! Pontuação: " + score + " pontos.";
    });
    checkLocalSeparator();
});

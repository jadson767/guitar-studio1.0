
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { File } from "node:buffer";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { fal } from "@fal-ai/client";

const appDirectory = path.dirname(fileURLToPath(import.meta.url));

dotenv.config({ path: path.join(appDirectory, ".env") });

// ==========================================
// CONFIGURAÇÕES
// ==========================================

const port = Number(process.env.PORT || 8765);

const maxUploadBytes = 100 * 1024 * 1024;

const FAL_KEY = process.env.FAL_KEY?.trim();

if (!FAL_KEY) {
    console.error("ERRO: FAL_KEY não encontrada no arquivo .env.");
} else {
    fal.config({
        credentials: FAL_KEY
    });
}

console.log("FAL_KEY carregada:", Boolean(FAL_KEY));

const allowedExtensions = new Set([
    ".aac",
    ".flac",
    ".m4a",
    ".mp3",
    ".mp4",
    ".oga",
    ".ogg",
    ".wav",
    ".webm",
    ".wma",
    ".mov"
]);

const staticFiles = new Map([
    ["/", ["h.tt.html", "text/html; charset=utf-8"]],
    ["/h.tt.html", ["h.tt.html", "text/html; charset=utf-8"]],
    ["/hhkk.css", ["hhkk.css", "text/css; charset=utf-8"]],
    ["/aldio.js", ["aldio.js", "text/javascript; charset=utf-8"]]
]);

// ==========================================
// RESPOSTA JSON
// ==========================================

function sendJson(response, status, data) {
    response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8"
    });

    response.end(JSON.stringify(data));
}

// ==========================================
// RECEBER ARQUIVO
// ==========================================

function getRequestBody(request) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let receivedBytes = 0;
        let oversized = false;

        request.on("data", chunk => {
            if (oversized) return;

            receivedBytes += chunk.length;

            if (receivedBytes > maxUploadBytes) {
                oversized = true;
                chunks.length = 0;

                reject(
                    Object.assign(
                        new Error("O arquivo deve ter até 100 MB."),
                        { status: 413 }
                    )
                );

                return;
            }

            chunks.push(chunk);
        });

        request.on("end", () => {
            if (!oversized) {
                resolve(Buffer.concat(chunks));
            }
        });

        request.on("error", reject);
    });
}

// ==========================================
// ISOLAR VIOLÃO COM FAL.AI
// ==========================================

async function handleIsolation(request, response) {

    if (!FAL_KEY) {
        sendJson(response, 503, {
            error: "Configure FAL_KEY no arquivo .env."
        });

        request.resume();
        return;
    }

    const declaredLength = Number(
        request.headers["content-length"] || 0
    );

    if (declaredLength > maxUploadBytes) {
        sendJson(response, 413, {
            error: "O arquivo deve ter até 100 MB."
        });

        request.resume();
        return;
    }

    let suppliedFilename = "musica.mp3";

    try {
        const header = request.headers["x-audio-filename"];

        if (typeof header === "string") {
            suppliedFilename = decodeURIComponent(header);
        }

    } catch {
        sendJson(response, 400, {
            error: "Nome de arquivo inválido."
        });

        request.resume();
        return;
    }

    const filename = path
        .basename(suppliedFilename)
        .replace(/[^\w.-]/g, "_");

    const extension = path.extname(filename).toLowerCase();

    if (!allowedExtensions.has(extension)) {
        sendJson(response, 415, {
            error: "Formato de áudio ou vídeo não suportado."
        });

        request.resume();
        return;
    }

    try {

        console.log("Recebendo música:", filename);

        // Receber áudio
        const audioBuffer = await getRequestBody(request);

        if (audioBuffer.length === 0) {
            sendJson(response, 400, {
                error: "O arquivo enviado está vazio."
            });

            return;
        }

        console.log("Tamanho do áudio:", audioBuffer.length);

        // Criar arquivo para envio
        const audioFile = new File(
            [audioBuffer],
            filename,
            {
                type: request.headers["content-type"] ||
                    "application/octet-stream"
            }
        );

        // Enviar áudio para armazenamento da fal.ai
        console.log("Enviando áudio para fal.ai...");

        const uploadedAudioUrl = await fal.storage.upload(audioFile);

        console.log("Áudio enviado. Iniciando separação...");

        // Separar instrumentos
        const result = await fal.subscribe("fal-ai/demucs", {
            input: {
                audio_url: uploadedAudioUrl,
                model: "htdemucs_6s",
                stems: ["guitar"],
                output_format: "mp3",
                shifts: 1
            },
            logs: true
        });

        console.log("Separação concluída.");

        // Verificar resultado
        const guitarUrl = result.data?.guitar?.url;

        if (typeof guitarUrl !== "string") {
            console.error("Resposta recebida:", result.data);

            throw new Error(
                "A fal.ai não retornou a faixa de violão."
            );
        }

        // Baixar faixa separada
        console.log("Baixando faixa de violão...");

        const guitarResponse = await fetch(guitarUrl);

        if (!guitarResponse.ok) {
            throw new Error(
                "Não foi possível baixar a faixa de violão."
            );
        }

        const guitarAudio = Buffer.from(
            await guitarResponse.arrayBuffer()
        );

        // Devolver áudio ao aplicativo
        response.writeHead(200, {
            "Content-Type": "audio/mpeg",
            "Content-Length": guitarAudio.length,
            "Content-Disposition":
                'attachment; filename="violao-isolado.mp3"',
            "X-Content-Type-Options": "nosniff"
        });

        response.end(guitarAudio);

        console.log("Violão enviado ao aplicativo.");

    } catch (error) {

        console.error("ERRO FAL.AI:", error);

        console.error(
            "STATUS:",
            error.status || error.statusCode
        );

        console.error(
            "DETALHES:",
            error.body || error.message
        );

        if (!response.headersSent) {
            sendJson(
                response,
                error.status || error.statusCode || 502,
                {
                    error: error.message ||
                        "Falha ao processar o áudio na fal.ai."
                }
            );
        } else {
            response.end();
        }
    }
}

// ==========================================
// SERVIDOR HTTP
// ==========================================

const server = createServer(async (request, response) => {

    const requestUrl = new URL(
        request.url,
        `http://${request.headers.host || "localhost"}`
    );

    // Verificar disponibilidade da API
    if (
        request.method === "GET" &&
        requestUrl.pathname === "/api/status"
    ) {
        sendJson(response, 200, {
            falAvailable: Boolean(FAL_KEY)
        });

        return;
    }

    // Isolar violão
    if (
        request.method === "POST" &&
        requestUrl.pathname === "/api/isolate-guitar"
    ) {
        await handleIsolation(request, response);
        return;
    }

    // Carregar arquivos do aplicativo
    if (
        request.method === "GET" &&
        staticFiles.has(requestUrl.pathname)
    ) {
        const [filename, contentType] =
            staticFiles.get(requestUrl.pathname);

        try {
            const content = await readFile(
                path.join(appDirectory, filename)
            );

            response.writeHead(200, {
                "Content-Type": contentType,
                "Content-Length": content.length,
                "X-Content-Type-Options": "nosniff"
            });

            response.end(content);

        } catch (error) {

            console.error(
                "Erro ao carregar arquivo:",
                error.message
            );

            sendJson(response, 500, {
                error: "Não foi possível carregar a aplicação."
            });
        }

        return;
    }

    // Rota não encontrada
    sendJson(response, 404, {
        error: "Rota não encontrada."
    });

});

// ==========================================
// INICIALIZAÇÃO
// ==========================================

server.requestTimeout = 35 * 60 * 1000;
server.headersTimeout = 60 * 1000;

server.listen(port, "127.0.0.1", () => {

    console.log(
        `Treinador de violão disponível em http://127.0.0.1:${port}`
    );

    console.log(
        FAL_KEY
            ? "Isolamento de violão disponível."
            : "Isolamento desativado: configure FAL_KEY."
    );

});

import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import express from "express";
import multer from "multer";
import { config, projectRoot } from "./config.js";
import { FIELD_DEFINITIONS } from "./domain.js";
import { extractFields } from "./extractor.js";
import { createLogger, diagnosticReportPath, flushLogs } from "./logger.js";
import { buildDossier } from "./parsers.js";
import { cleanFileName, makeId } from "./utils.js";
import { generateCalculatiefiche } from "./workbook.js";

const app = express();
const appLogger = createLogger({ service: "winsol-calculatie-agent" });
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.maxUploadBytes,
    files: config.maxFiles,
  },
});

app.use((request, response, next) => {
  const requestId = request.get("x-request-id") || makeId("req");
  const startedAt = Date.now();
  request.requestId = requestId;
  request.log = appLogger.child({ requestId });
  response.setHeader("x-request-id", requestId);
  request.log.info("http.request.started", {
    method: request.method,
    path: request.path,
    contentLength: Number(request.get("content-length")) || undefined,
  });
  response.on("finish", () => {
    request.log.info("http.request.completed", {
      method: request.method,
      path: request.path,
      statusCode: response.statusCode,
      durationMs: Date.now() - startedAt,
    });
  });
  next();
});

app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(projectRoot, "public")));

app.get("/api/config", (_request, response) => {
  response.json({
    hasAnthropicKey: Boolean(process.env.ANTHROPIC_API_KEY),
    model: config.anthropicModel,
    fields: FIELD_DEFINITIONS,
  });
});

app.post("/api/client-error", (request, response) => {
  const parentRequestId = request.body?.parentRequestId || request.get("x-parent-request-id") || null;
  const log = appLogger.child({
    requestId: parentRequestId || request.requestId,
    dossierId: request.body?.dossierId || undefined,
    clientErrorRequestId: request.requestId,
  });
  const clientError = new Error(request.body?.message || "Onbekende browserfout");
  clientError.name = request.body?.type || "ClientError";
  if (request.body?.stack) clientError.stack = request.body.stack;

  log.error("client.runtime.failed", clientError, {
    page: request.body?.page,
    source: request.body?.source,
    line: request.body?.line,
    column: request.body?.column,
    userAgent: request.body?.userAgent,
  });
  response.status(204).end();
});

app.post("/api/analyze", upload.array("files", config.maxFiles), async (request, response) => {
  const dossierId = makeId("dossier");
  const log = request.log.child({ dossierId });
  const startedAt = Date.now();
  try {
    if (!request.files?.length) {
      log.warn("analysis.validation.failed", { reason: "no_files" });
      return sendError(response, request, 400,
        "Geen bestanden ontvangen.",
        "Voeg minstens één MSG-bestand en de dossierbijlagen toe.");
    }

    log.info("analysis.started", {
      fileCount: request.files.length,
      totalUploadBytes: request.files.reduce((sum, file) => sum + file.size, 0),
    });
    const dossier = await buildDossier(request.files, { logger: log });
    if (!dossier.requirements.hasEmail) {
      log.warn("analysis.validation.failed", { reason: "missing_email" });
      return sendError(response, request, 400,
        "Geen MSG/e-mail gevonden.",
        "Voor deze MVP moet ieder dossier een MSG-mail bevatten.");
    }
    if (!dossier.requirements.hasSupportingDocument) {
      log.warn("analysis.validation.failed", { reason: "missing_supporting_document" });
      return sendError(response, request, 400,
        "Geen ondersteunende bijlage gevonden.",
        "Voeg naast de MSG-mail minstens één PDF, XLSX/XLSM of tekstbestand toe.");
    }

    const extraction = await extractFields(dossier, {
      apiKey: process.env.ANTHROPIC_API_KEY,
      model: config.anthropicModel,
      logger: log,
    });

    log.info("analysis.completed", {
      durationMs: Date.now() - startedAt,
      mode: extraction.mode,
      model: extraction.model,
      warningCount: extraction.warnings?.length || 0,
      documentCount: dossier.documents.length,
    });
    response.json({
      dossierId,
      requestId: request.requestId,
      diagnosticReport: diagnosticReportPath(request.requestId),
      extraction,
      documents: dossier.documents.map(({ text, aiText, hash, metadata, ...document }) => ({
        ...document,
        metadata: compactDocumentMetadata(metadata),
      })),
      requirements: dossier.requirements,
    });
  } catch (error) {
    log.error("analysis.failed", error, {
      durationMs: Date.now() - startedAt,
      fileCount: request.files?.length || 0,
    });
    sendError(response, request, 500,
      "Analyse mislukt.",
      "Bekijk de serverlogs met de foutreferentie of probeer het dossier opnieuw.");
  }
});

function compactDocumentMetadata(metadata = {}) {
  const { measurementAnalysis, ...safeMetadata } = metadata;
  return safeMetadata;
}

app.post("/api/generate", async (request, response) => {
  const startedAt = Date.now();
  const requestedDossierId = request.body?.dossierId || makeId("dossier");
  const log = request.log.child({ dossierId: cleanFileName(requestedDossierId) });
  try {
    const { extraction, documents = [], dossierId = makeId("dossier") } = request.body || {};
    if (!extraction?.fields) {
      log.warn("generation.validation.failed", { reason: "missing_extraction" });
      return sendError(response, request, 400,
        "Geen extractieresultaat ontvangen.",
        "Analyseer eerst een dossier voordat de calculatiefiche wordt gemaakt.");
    }

    const safeId = cleanFileName(dossierId);
    const outputName = `Calculatiefiche-${safeId}.xlsx`;
    const outputPath = path.join(config.generatedDir, outputName);
    await generateCalculatiefiche({
      extraction,
      documents,
      templatePath: config.templatePath,
      outputPath,
      logger: log,
    });

    response.download(outputPath, outputName, (error) => {
      if (error) {
        log.error("workbook.download.failed", error, {
          outputName,
          durationMs: Date.now() - startedAt,
        });
      } else {
        log.info("workbook.download.completed", {
          outputName,
          durationMs: Date.now() - startedAt,
        });
      }
      setTimeout(() => {
        fs.unlink(outputPath).catch((cleanupError) => {
          if (cleanupError.code !== "ENOENT") {
            log.warn("workbook.cleanup.failed", {
              outputName,
              errorCode: cleanupError.code,
              errorMessage: cleanupError.message,
            });
          }
        });
      }, 60_000);
    });
  } catch (error) {
    log.error("generation.failed", error, {
      durationMs: Date.now() - startedAt,
      documentCount: request.body?.documents?.length || 0,
    });
    sendError(response, request, 500,
      "Calculatiefiche kon niet worden gegenereerd.",
      "Bekijk de serverlogs met de foutreferentie of probeer opnieuw.");
  }
});

app.get("*splat", (_request, response) => {
  response.sendFile(path.join(projectRoot, "public", "index.html"));
});

app.use((error, request, response, _next) => {
  const statusCode = error instanceof multer.MulterError || error?.type === "entity.too.large"
    ? 400
    : 500;
  request.log?.error("http.unhandled_error", error, {
    method: request.method,
    path: request.path,
    statusCode,
  });

  if (response.headersSent) return;
  const publicDetail = error instanceof multer.MulterError
    ? multerMessage(error)
    : statusCode === 400
      ? "De aanvraag is te groot of ongeldig."
      : "Bekijk de serverlogs met de foutreferentie.";
  sendError(response, request, statusCode, "Aanvraag kon niet worden verwerkt.", publicDetail);
});

app.listen(config.port, () => {
  appLogger.info("server.started", {
    port: config.port,
    url: `http://localhost:${config.port}`,
    anthropicEnabled: Boolean(process.env.ANTHROPIC_API_KEY),
    anthropicModel: config.anthropicModel,
    logsDir: config.logsDir,
  });
});

process.on("unhandledRejection", (error) => {
  appLogger.error("process.unhandled_rejection", error);
});

process.on("uncaughtException", async (error) => {
  appLogger.error("process.uncaught_exception", error);
  await flushLogs();
  process.exit(1);
});

function sendError(response, request, statusCode, error, detail) {
  return response.status(statusCode).json({
    error,
    detail,
    referenceId: request.requestId,
    diagnosticReport: diagnosticReportPath(request.requestId),
  });
}

function multerMessage(error) {
  if (error.code === "LIMIT_FILE_SIZE") {
    return `Een bestand overschrijdt de limiet van ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB.`;
  }
  if (error.code === "LIMIT_FILE_COUNT") {
    return `Er zijn meer dan ${config.maxFiles} bestanden toegevoegd.`;
  }
  return `Uploadfout: ${error.code}.`;
}

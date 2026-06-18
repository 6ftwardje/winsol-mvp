import path from "node:path";
import MsgReaderPackage from "@kenjiuno/msgreader";
import ExcelJS from "exceljs";
import { PDFParse } from "pdf-parse";
import { analyzeMeasurementWorkbook } from "./measurements.js";
import { cleanFileName, makeId, normalizeWhitespace, sha256, withLineNumbers } from "./utils.js";

const TEXT_EXTENSIONS = new Set([".txt", ".csv", ".md"]);
const EXCEL_EXTENSIONS = new Set([".xlsx", ".xlsm"]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);
const MsgReader = MsgReaderPackage.default || MsgReaderPackage;

export async function buildDossier(uploadedFiles, { logger } = {}) {
  const startedAt = Date.now();
  const rawFiles = [];
  logger?.info("dossier.build.started", {
    uploadedFileCount: uploadedFiles.length,
    uploadedFiles: uploadedFiles.map((file) => ({
      fileName: cleanFileName(file.originalname),
      size: file.buffer.length,
    })),
  });

  for (const file of uploadedFiles) {
    rawFiles.push({
      fileName: cleanFileName(file.originalname),
      buffer: file.buffer,
      origin: "upload",
      parentFile: null,
    });

    if (path.extname(file.originalname).toLowerCase() === ".msg") {
      rawFiles.push(...extractMsgAttachments(file.buffer, file.originalname, logger));
    }
  }

  const deduplicated = [];
  const hashes = new Map();

  for (const file of rawFiles) {
    const hash = sha256(file.buffer);
    const existing = hashes.get(hash);
    if (existing) {
      existing.duplicateNames.push(file.fileName);
      logger?.info("dossier.duplicate.detected", {
        fileName: file.fileName,
        originalFileName: existing.fileName,
      });
      continue;
    }
    const item = { ...file, hash, duplicateNames: [] };
    hashes.set(hash, item);
    deduplicated.push(item);
  }

  const documents = [];
  for (const file of deduplicated) {
    documents.push(await parseFile(file, logger));
  }

  const result = {
    documents,
    requirements: {
      hasEmail: documents.some((document) => document.type === "email"),
      hasSupportingDocument: documents.some((document) =>
        ["pdf", "excel", "text"].includes(document.type),
      ),
    },
  };
  logger?.info("dossier.build.completed", {
    durationMs: Date.now() - startedAt,
    documentCount: documents.length,
    processedCount: documents.filter((document) => document.status === "processed").length,
    errorCount: documents.filter((document) => document.status === "error").length,
    unsupportedCount: documents.filter((document) => document.status === "unsupported").length,
    requirements: result.requirements,
  });
  return result;
}

function extractMsgAttachments(buffer, parentFile, logger) {
  try {
    const reader = new MsgReader(buffer);
    const info = reader.getFileData();
    const attachments = (info.attachments || [])
      .map((attachment) => {
        const extracted = reader.getAttachment(attachment);
        return {
          fileName: cleanFileName(extracted.fileName || attachment.fileName || "bijlage"),
          buffer: Buffer.from(extracted.content),
          origin: "msg_attachment",
          parentFile: cleanFileName(parentFile),
        };
      })
      .filter((attachment) => attachment.buffer.length > 0);
    logger?.info("msg.attachments.extracted", {
      fileName: cleanFileName(parentFile),
      attachmentCount: attachments.length,
    });
    return attachments;
  } catch (error) {
    logger?.error("msg.attachments.failed", error, {
      fileName: cleanFileName(parentFile),
      size: buffer.length,
    });
    return [];
  }
}

async function parseFile(file, logger) {
  const startedAt = Date.now();
  const extension = path.extname(file.fileName).toLowerCase();
  const base = {
    id: makeId("doc"),
    fileName: file.fileName,
    extension,
    origin: file.origin,
    parentFile: file.parentFile,
    size: file.buffer.length,
    hash: file.hash,
    duplicateNames: file.duplicateNames,
    status: "processed",
    warning: "",
    text: "",
    aiText: "",
    metadata: {},
  };

  try {
    let document;
    if (extension === ".msg") document = parseMsg(file.buffer, base);
    else if (extension === ".pdf") document = await parsePdf(file.buffer, base);
    else if (EXCEL_EXTENSIONS.has(extension)) document = await parseExcel(file.buffer, base);
    else if (TEXT_EXTENSIONS.has(extension)) document = parseText(file.buffer, base);
    if (IMAGE_EXTENSIONS.has(extension)) {
      document = {
        ...base,
        type: "image",
        status: "inventory_only",
        warning: "Afbeeldingen worden in deze MVP niet met OCR verwerkt.",
      };
    }
    if (!document) {
      document = {
        ...base,
        type: "unsupported",
        status: "unsupported",
        warning: `Bestandstype ${extension || "onbekend"} wordt nog niet uitgelezen.`,
      };
    }
    logger?.info("document.parse.completed", {
      durationMs: Date.now() - startedAt,
      documentId: document.id,
      fileName: document.fileName,
      type: document.type,
      status: document.status,
      size: document.size,
      extractedCharacters: document.text.length,
      warning: document.warning || undefined,
    });
    return document;
  } catch (error) {
    const document = {
      ...base,
      type: typeFromExtension(extension),
      status: "error",
      warning: `Kon bestand niet verwerken: ${error.message}`,
    };
    logger?.error("document.parse.failed", error, {
      durationMs: Date.now() - startedAt,
      documentId: document.id,
      fileName: document.fileName,
      extension,
      size: document.size,
      origin: document.origin,
      parentFile: document.parentFile,
    });
    return document;
  }
}

function parseMsg(buffer, base) {
  const reader = new MsgReader(buffer);
  const info = reader.getFileData();
  const recipients = (info.recipients || [])
    .map((recipient) => recipient.email || recipient.name)
    .filter(Boolean);
  const body = normalizeWhitespace(info.body || "");
  const header = [
    `Onderwerp: ${info.subject || ""}`,
    `Afzender: ${info.senderName || ""} <${info.senderEmail || ""}>`,
    `Ontvangers: ${recipients.join(", ")}`,
    `Datum: ${info.clientSubmitTime || info.messageDeliveryTime || info.creationTime || ""}`,
  ].join("\n");
  const text = `${header}\n\n${body}`;

  return {
    ...base,
    type: "email",
    text,
    aiText: withLineNumbers(text, 1000).slice(0, 30000),
    metadata: {
      subject: info.subject || "",
      senderName: info.senderName || "",
      senderEmail: info.senderEmail || "",
      recipients,
      date: info.clientSubmitTime || info.messageDeliveryTime || info.creationTime || "",
      attachmentCount: (info.attachments || []).length,
    },
  };
}

async function parsePdf(buffer, base) {
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText();
    const text = normalizeWhitespace(result.text || "");
    const aiText = selectRelevantText(text, 30000);
    return {
      ...base,
      type: "pdf",
      text,
      aiText: withLineNumbers(aiText, 1000),
      metadata: { pages: result.total || result.pages?.length || null },
      warning: text.length < 100
        ? "Weinig tekst gevonden. Dit kan een gescande PDF zijn; OCR volgt later."
        : "",
    };
  } finally {
    await parser.destroy();
  }
}

async function parseExcel(buffer, base) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const measurementAnalysis = analyzeMeasurementWorkbook(workbook);
  const sections = [];
  const sheetNames = [];

  workbook.eachSheet((sheet) => {
    sheetNames.push(sheet.name);
    const rows = [];
    const rowLimit = Math.min(sheet.actualRowCount || sheet.rowCount, 450);
    const columnLimit = Math.min(sheet.actualColumnCount || sheet.columnCount, 45);

    for (let rowNumber = 1; rowNumber <= rowLimit; rowNumber += 1) {
      const row = sheet.getRow(rowNumber);
      const cells = [];
      for (let columnNumber = 1; columnNumber <= columnLimit; columnNumber += 1) {
        const cell = row.getCell(columnNumber);
        const value = displayCellValue(cell);
        if (value !== "") cells.push(`${cell.address}=${value}`);
      }
      if (cells.length) rows.push(`rij ${rowNumber}: ${cells.join(" | ")}`);
    }

    sections.push(`SHEET: ${sheet.name}\n${rows.join("\n")}`);
  });

  const text = sections.join("\n\n");
  return {
    ...base,
    type: "excel",
    text,
    aiText: selectRelevantExcelText(text, 35000),
    metadata: { sheetNames, measurementAnalysis },
  };
}

function parseText(buffer, base) {
  const text = normalizeWhitespace(buffer.toString("utf8"));
  return {
    ...base,
    type: "text",
    text,
    aiText: withLineNumbers(selectRelevantText(text, 25000), 1000),
  };
}

function displayCellValue(cell) {
  if (cell.value === null || cell.value === undefined) return "";
  if (cell.formula) {
    const result = cell.result;
    return result === null || result === undefined
      ? String(cell.formula)
      : String(result);
  }
  if (cell.value instanceof Date) return cell.value.toISOString().slice(0, 10);
  if (typeof cell.value === "object") {
    if ("text" in cell.value) return String(cell.value.text);
    if ("richText" in cell.value) {
      return cell.value.richText.map((part) => part.text).join("");
    }
    if ("result" in cell.value) return String(cell.value.result ?? "");
  }
  return String(cell.value);
}

function selectRelevantText(text, maxCharacters) {
  if (text.length <= maxCharacters) return text;
  const lines = text.split("\n");
  const keyword = /aannemer|bouwheer|opdrachtgever|project|adres|locatie|offerte|prijs|deadline|uiterlijk|planning|opmeting|plaatsing|uitvoering|aanbested|ruwbouw|pvc|aluminium|\balu\b|straat|postcode|blok|fase|kleur|folie|\bral\b|\bncs\b|uw.?waarde|epb|warmtedoorgang|w\/m/i;
  const selected = new Set(lines.slice(0, 80));
  lines.forEach((line, index) => {
    if (!keyword.test(line)) return;
    for (let offset = -1; offset <= 1; offset += 1) {
      if (lines[index + offset]) selected.add(lines[index + offset]);
    }
  });
  return [...selected].join("\n").slice(0, maxCharacters);
}

function selectRelevantExcelText(text, maxCharacters) {
  if (text.length <= maxCharacters) return text;
  const lines = text.split("\n");
  const keyword = /SHEET:|project|adres|bouwheer|aannemer|omschrijving|profiel|pvc|aluminium|\balu\b|planning|uitvoering|aanbested|type|materiaal|aantal|breedte|lengte|hoogte|oppervlakte|\bopp\.?|m²|kleur|folie|\bral\b|\bncs\b|uw.?waarde|epb/i;
  return lines.filter((line) => keyword.test(line)).join("\n").slice(0, maxCharacters);
}

function typeFromExtension(extension) {
  if (extension === ".msg") return "email";
  if (extension === ".pdf") return "pdf";
  if (EXCEL_EXTENSIONS.has(extension)) return "excel";
  if (TEXT_EXTENSIONS.has(extension)) return "text";
  return "unsupported";
}

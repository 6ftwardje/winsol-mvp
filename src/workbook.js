import fs from "node:fs/promises";
import path from "node:path";
import ExcelJS from "exceljs";
import { FIELD_DEFINITIONS } from "./domain.js";
import { formatValue } from "./utils.js";

const LABELS = Object.fromEntries(FIELD_DEFINITIONS.map((field) => [field.key, field.label]));

export async function generateCalculatiefiche({ extraction, documents, templatePath, outputPath, logger }) {
  const startedAt = Date.now();
  logger?.info("workbook.generation.started", {
    templatePath,
    outputPath,
    documentCount: documents.length,
  });

  try {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(templatePath);

    const existingOverview = workbook.getWorksheet("Dossieroverzicht");
    if (existingOverview) workbook.removeWorksheet(existingOverview.id);
    const overview = workbook.addWorksheet("Dossieroverzicht", { properties: { tabColor: { argb: "FFFED501" } } });
    workbook.views = [{ activeTab: overview.id - 1 }];

    buildOverview(overview, extraction, documents);
    cleanAndFillTemplate(workbook, extraction, documents);

    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await workbook.xlsx.writeFile(outputPath);
    const stats = await fs.stat(outputPath);
    logger?.info("workbook.generation.completed", {
      durationMs: Date.now() - startedAt,
      outputPath,
      outputSize: stats.size,
      worksheetCount: workbook.worksheets.length,
    });
    return outputPath;
  } catch (error) {
    logger?.error("workbook.generation.failed", error, {
      durationMs: Date.now() - startedAt,
      templatePath,
      outputPath,
    });
    throw error;
  }
}

function buildOverview(sheet, extraction, documents) {
  sheet.views = [{ state: "frozen", ySplit: 4, showGridLines: false }];
  sheet.columns = [
    { key: "label", width: 24 },
    { key: "value", width: 48 },
    { key: "status", width: 17 },
    { key: "source", width: 44 },
  ];

  sheet.mergeCells("A1:D1");
  sheet.getCell("A1").value = "WINSOL · DOSSIEROVERZICHT";
  sheet.getCell("A1").font = { name: "Arial", size: 18, bold: true, color: { argb: "FF151515" } };
  sheet.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFED501" } };
  sheet.getCell("A1").alignment = { vertical: "middle" };
  sheet.getRow(1).height = 34;

  sheet.mergeCells("A2:D2");
  sheet.getCell("A2").value = `Gegenereerd op ${new Intl.DateTimeFormat("nl-BE", {
    dateStyle: "long",
    timeStyle: "short",
  }).format(new Date())} · Controleer waarschuwingen en bronnen voor gebruik.`;
  sheet.getCell("A2").font = { italic: true, color: { argb: "FF555555" } };
  sheet.getRow(2).height = 24;

  const headerRow = sheet.getRow(4);
  headerRow.values = ["Veld", "Waarde", "Status", "Bron"];
  headerRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
  headerRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF222222" } };
  headerRow.height = 24;

  let rowNumber = 5;
  for (const definition of FIELD_DEFINITIONS) {
    const field = extraction.fields[definition.key];
    const sources = (field.sources || [])
      .map((source) => `${source.fileName}${source.location ? ` · ${source.location}` : ""}: “${source.quote}”`)
      .join("\n");
    const row = sheet.getRow(rowNumber);
    row.values = [
      definition.label,
      formatValue(field.value) || "Niet gevonden",
      statusLabel(field.status, field.confidence),
      sources || "Geen bron",
    ];
    row.alignment = { vertical: "top", wrapText: true };
    const valueLineCount = String(formatValue(field.value) || "").split("\n").length;
    row.height = Math.max(34, 18 * Math.min(12, Math.max(valueLineCount, sources.split("\n").length + 1)));
    row.getCell(1).font = { bold: true };
    row.getCell(3).fill = statusFill(field.status);
    rowNumber += 1;
  }

  rowNumber += 1;
  sheet.mergeCells(`A${rowNumber}:D${rowNumber}`);
  sheet.getCell(`A${rowNumber}`).value = "WAARSCHUWINGEN";
  sheet.getCell(`A${rowNumber}`).font = { bold: true };
  sheet.getCell(`A${rowNumber}`).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFE7A3" } };
  rowNumber += 1;

  const warnings = extraction.warnings?.length ? extraction.warnings : ["Geen automatische waarschuwingen."];
  for (const warning of warnings) {
    sheet.mergeCells(`A${rowNumber}:D${rowNumber}`);
    sheet.getCell(`A${rowNumber}`).value = `• ${warning}`;
    sheet.getCell(`A${rowNumber}`).alignment = { wrapText: true, vertical: "top" };
    rowNumber += 1;
  }

  rowNumber += 1;
  sheet.mergeCells(`A${rowNumber}:D${rowNumber}`);
  sheet.getCell(`A${rowNumber}`).value = "ONTVANGEN DOCUMENTEN";
  sheet.getCell(`A${rowNumber}`).font = { bold: true };
  sheet.getCell(`A${rowNumber}`).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFECECEC" } };
  rowNumber += 1;

  for (const document of documents) {
    const row = sheet.getRow(rowNumber);
    row.values = [
      document.fileName,
      `${document.type} · ${formatBytes(document.size)}`,
      document.status,
      document.warning || (document.parentFile ? `Bijlage uit ${document.parentFile}` : document.origin),
    ];
    row.alignment = { wrapText: true, vertical: "top" };
    rowNumber += 1;
  }

  sheet.getColumn(1).alignment = { vertical: "top" };
  sheet.getColumn(2).alignment = { vertical: "top", wrapText: true };
  sheet.getColumn(3).alignment = { vertical: "top", wrapText: true };
  sheet.getColumn(4).alignment = { vertical: "top", wrapText: true };
  sheet.autoFilter = `A4:D${3 + FIELD_DEFINITIONS.length}`;
}

function cleanAndFillTemplate(workbook, extraction, documents) {
  const sheet = workbook.getWorksheet("calculatiefiche") || workbook.worksheets[0];
  if (!sheet) return;

  const editableCells = ["C3", "C4", "C5", "C6", "C8", "C10", "C12", "C15", "C16", "C17", "C18", "C19", "C20", "C21", "C22", "C23", "C24", "C25", "C27", "C30"];
  editableCells.forEach((address) => {
    sheet.getCell(address).value = null;
  });
  for (let row = 34; row <= 57; row += 1) {
    for (let column = 1; column <= 15; column += 1) {
      sheet.getRow(row).getCell(column).value = null;
    }
  }

  sheet.getCell("A1").value = `CALCULATIEFICHE: ${formatValue(extraction.fields.contractor.value) || "ONBEKENDE AANNEMER"}`;
  sheet.getCell("C3").value = formatValue(extraction.fields.uwValues?.value);
  sheet.getCell("C4").value = formatValue(extraction.fields.materials.value);
  sheet.getCell("C5").value = formatValue(extraction.fields.color?.value);
  sheet.getCell("C30").value = documents.map((document) => document.fileName).join("\n");
  sheet.getCell("C30").alignment = { wrapText: true, vertical: "top" };

  const summary = [
    `AANNEMER: ${formatValue(extraction.fields.contractor.value) || "niet gevonden"}`,
    `LOCATIE: ${formatValue(extraction.fields.location.value) || "niet gevonden"}`,
    `OFFERTE UITERLIJK: ${formatValue(extraction.fields.quoteDeadline.value) || "niet gevonden"}`,
    `UITVOERING: ${formatValue(extraction.fields.executionPeriod.value) || "niet gevonden"}`,
    `STATUS: ${formatValue(extraction.fields.projectStatus.value) || "onbekend"}`,
    `MATERIAAL: ${formatValue(extraction.fields.materials.value) || "niet gevonden"}`,
    `KLEUR: ${formatValue(extraction.fields.color?.value) || "niet gevonden"}`,
    `RAAMTYPES / M²: ${formatValue(extraction.fields.windowTypeAreas?.value) || "niet gevonden"}`,
    `UW RAMEN: ${formatValue(extraction.fields.uwValues?.value) || "niet gevonden"}`,
    "",
    "Bronnen en waarschuwingen: zie tabblad Dossieroverzicht.",
  ];
  summary.forEach((line, index) => {
    sheet.getCell(`A${34 + index}`).value = line;
  });
}

function statusLabel(status, confidence) {
  const labels = {
    found: "Gevonden",
    missing: "Niet gevonden",
    ambiguous: "Ambigu",
    conflict: "Conflict",
    needs_review: "Controleren",
  };
  return `${labels[status] || status} · ${confidence}`;
}

function statusFill(status) {
  const colors = {
    found: "FFDDF3E4",
    missing: "FFFFE7A3",
    ambiguous: "FFFFE7A3",
    conflict: "FFFFC7CE",
    needs_review: "FFFFE7A3",
  };
  return { type: "pattern", pattern: "solid", fgColor: { argb: colors[status] || "FFECECEC" } };
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ExcelJS from "exceljs";
import { projectRoot } from "../src/config.js";
import { extractFields } from "../src/extractor.js";
import { createLogger, diagnosticReportPath, flushLogs } from "../src/logger.js";
import { analyzeMeasurementWorkbook } from "../src/measurements.js";
import { generateCalculatiefiche } from "../src/workbook.js";

function syntheticDossier() {
  return {
    requirements: { hasEmail: true, hasSupportingDocument: true },
    documents: [
      {
        id: "mail-1",
        fileName: "prijsaanvraag.msg",
        type: "email",
        status: "processed",
        size: 100,
        origin: "upload",
        text: [
          "Onderwerp: prijsaanvraag buitenschrijnwerk te Gent",
          "Van: Calculator <calculator@voorbeeldbouw.be>",
          "Project: Nieuwbouw aan de Voorbeeldstraat 10, 9000 Gent",
          "De werken zijn in uitvoering.",
          "Plaatsing voorzien augustus/september 2026.",
          "Materiaal: PVC en aluminium.",
          "Kleur: folie RAL 7016 buitenzijde, wit binnenzijde.",
        ].join("\n"),
      },
      {
        id: "excel-1",
        fileName: "meetstaat.xlsx",
        type: "excel",
        status: "processed",
        size: 100,
        origin: "upload",
        text: "Type | Aantal | Breedte [m] | Hoogte [m]",
        metadata: {
          measurementAnalysis: {
            status: "conflict",
            confidence: "medium",
            warnings: ["Berekend totaal 5,000 m² wijkt af van expliciet totaal 5,200 m²."],
            selected: {
              sheetName: "Meetstaat",
              headerRow: 1,
              headerQuote: "Type | Aantal | Breedte [m] | Hoogte [m]",
              rowCount: 2,
              pieces: 3,
              computedTotalM2: 5,
              score: 100,
              breakdown: [
                { type: "R1", pieces: 2, areaM2: 3, materials: ["PVC"] },
                { type: "R2", pieces: 1, areaM2: 2, materials: ["ALU"] },
              ],
            },
            explicitTotals: [
              {
                sheetName: "Meetstaat",
                cell: "G5",
                valueM2: 5.2,
                quote: "Totaal m² 5,2",
              },
            ],
          },
        },
      },
      {
        id: "epb-1",
        fileName: "EPB-verslag.pdf",
        type: "pdf",
        status: "processed",
        size: 100,
        origin: "upload",
        text: "RAMEN\nTotale isolatiewaarde voor alle ramen\nUw-waarde max 1,35 W/m²K\nTe staven met een Uw-waardenrapport.",
      },
    ],
  };
}

test("synthetische case herkent kerngegevens en technische reviewstatussen zonder API", async () => {
  const dossier = syntheticDossier();
  const result = await extractFields(dossier, { apiKey: null, model: "test" });

  assert.equal(dossier.requirements.hasEmail, true);
  assert.equal(dossier.requirements.hasSupportingDocument, true);
  assert.match(result.fields.contractor.value, /voorbeeldbouw/i);
  assert.match(result.fields.location.value, /gent/i);
  assert.equal(result.fields.quoteDeadline.status, "missing");
  assert.match(result.fields.executionPeriod.value, /augustus\/september 2026/i);
  assert.equal(result.fields.projectStatus.value, "In uitvoering");
  assert.deepEqual(new Set(result.fields.materials.value), new Set(["PVC", "ALU"]));
  assert.match(result.fields.color.value, /RAL 7016/i);
  assert.match(result.fields.windowTypeAreas.value, /Totaal: 5,000 m²/);
  assert.match(result.fields.windowTypeAreas.value, /R1: 3,000 m²/);
  assert.equal(result.fields.windowTypeAreas.status, "conflict");
  assert.match(result.fields.windowTypeAreas.note, /5,200 m²/);
  assert.match(result.fields.uwValues.value, /EPB-eis: max\. 1,35 W\/m²K/);
  assert.match(result.fields.uwValues.value, /Per raam\/EPB-eenheid: niet gevonden/);
  assert.equal(result.fields.uwValues.status, "needs_review");

  for (const [key, field] of Object.entries(result.fields)) {
    if (field.status === "found") {
      assert.ok(field.sources.length > 0, `${key} mist bronvermelding`);
    }
  }
});

test("calculatiefiche wordt op basis van template gegenereerd", async () => {
  const dossier = syntheticDossier();
  const extraction = await extractFields(dossier, { apiKey: null, model: "test" });
  const outputPath = path.join(os.tmpdir(), `winsol-${Date.now()}.xlsx`);

  try {
    await generateCalculatiefiche({
      extraction,
      documents: dossier.documents,
      templatePath: path.join(projectRoot, "Output", "Calculatiefiche.xlsx"),
      outputPath,
    });

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(outputPath);
    assert.ok(workbook.getWorksheet("Dossieroverzicht"));
    assert.ok(workbook.getWorksheet("calculatiefiche"));
    assert.match(workbook.getWorksheet("calculatiefiche").getCell("A1").value, /VOORBEELDBOUW/i);
    assert.equal(workbook.getWorksheet("calculatiefiche").getCell("C4").value, "PVC + ALU");
    assert.match(workbook.getWorksheet("calculatiefiche").getCell("C3").value, /1,35 W\/m²K/);
    assert.match(workbook.getWorksheet("calculatiefiche").getCell("C5").value, /RAL 7016/i);
  } finally {
    await fs.unlink(outputPath).catch(() => {});
  }
});

test("meetstaatberekening herkent millimeters en negeert lege templaterijen", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Meetstaat klant X");
  sheet.addRow(["Type", "Aantal", "Breedte [mm]", "Hoogte [mm]", "Materiaal"]);
  sheet.addRow(["R1", 2, 1000, 1500, "PVC"]);
  sheet.addRow(["R2", 1, 2000, 1000, "ALU"]);
  sheet.addRow(["R3", 0, 5000, 5000, "PVC"]);

  const analysis = analyzeMeasurementWorkbook(workbook);

  assert.equal(analysis.status, "found");
  assert.equal(analysis.selected.pieces, 3);
  assert.equal(analysis.selected.computedTotalM2, 5);
  assert.deepEqual(
    analysis.selected.breakdown.map((item) => [item.type, item.areaM2]),
    [["R1", 3], ["R2", 2]],
  );
});

test("Uw-extractie onderscheidt werkelijke unitwaarden, gemiddelde en Uf", async () => {
  const documents = [
    {
      id: "mail-1",
      fileName: "aanvraag.msg",
      type: "email",
      text: "Onderwerp: aanvraag\nVan: klant@example.be",
    },
    {
      id: "epb-1",
      fileName: "Uw-waardenrapport EPB.pdf",
      type: "pdf",
      text: [
        "Uf profiel = 1,00 W/m²K",
        "Raam U0.01: Uw-waarde 1,12 W/m²K",
        "Raam U0.02: Uw-waarde 1,24 W/m²K",
        "Gemiddelde Uw-waarde 1,18 W/m²K",
      ].join("\n"),
    },
  ];

  const result = await extractFields({ documents }, { apiKey: null, model: "test" });
  const field = result.fields.uwValues;

  assert.equal(field.status, "found");
  assert.match(field.value, /U0\.01 = 1,12 W\/m²K/);
  assert.match(field.value, /U0\.02 = 1,24 W\/m²K/);
  assert.match(field.value, /Expliciet gemiddelde: 1,18 W\/m²K/);
  assert.doesNotMatch(field.value, /1,00 W\/m²K/);
});

test("diagnoseverslag toont huidige stap, foutoorzaak en IT-acties", async () => {
  const requestId = `req-test-${Date.now()}`;
  const logger = createLogger({
    service: "winsol-calculatie-agent",
    requestId,
    dossierId: "dossier-test",
  });

  logger.info("http.request.started", { method: "POST", path: "/api/analyze" });
  logger.info("dossier.build.started", {
    uploadedFileCount: 1,
    uploadedFiles: [{ fileName: "kapot.pdf", size: 12 }],
  });
  logger.error("document.parse.failed", new Error("Invalid PDF structure."), {
    documentId: "doc-test",
    fileName: "kapot.pdf",
    extension: ".pdf",
    size: 12,
  });
  logger.info("http.request.completed", {
    method: "POST",
    path: "/api/analyze",
    statusCode: 200,
    durationMs: 42,
  });
  await flushLogs();

  const relativePath = diagnosticReportPath(requestId);
  const absolutePath = path.join(projectRoot, relativePath);
  try {
    const report = JSON.parse(await fs.readFile(absolutePath, "utf8"));
    assert.equal(report.samenvatting.requestId, requestId);
    assert.equal(report.samenvatting.status, "VOLTOOID_MET_AANDACHTSPUNTEN");
    assert.equal(report.waarLooptHetVast.component, "PDF-parser");
    assert.match(report.waarLooptHetVast.technischeFout, /Invalid PDF/i);
    assert.ok(report.waarLooptHetVast.aanbevolenActiesVoorIT.length >= 2);
    assert.equal(report.bestanden.mislukt[0].bestand, "kapot.pdf");
    assert.ok(report.tijdlijn.length >= 4);
  } finally {
    await fs.unlink(absolutePath).catch(() => {});
  }
});

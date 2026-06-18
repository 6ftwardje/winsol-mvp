import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

const SENSITIVE_KEYS = /api[-_]?key|authorization|cookie|password|secret|bearer|access[-_]?token|refresh[-_]?token/i;
let writeQueue = Promise.resolve();
const diagnosticReports = new Map();

export function createLogger(context = {}) {
  return {
    debug(event, details = {}) {
      return writeLog("debug", event, context, details);
    },
    info(event, details = {}) {
      return writeLog("info", event, context, details);
    },
    warn(event, details = {}) {
      return writeLog("warn", event, context, details);
    },
    error(event, error, details = {}) {
      return writeLog("error", event, context, {
        ...details,
        error: serializeError(error),
      });
    },
    child(extraContext = {}) {
      return createLogger({ ...context, ...extraContext });
    },
  };
}

export async function flushLogs() {
  await writeQueue;
}

export function diagnosticReportPath(requestId) {
  return requestId ? `logs/requests/${safeIdentifier(requestId)}.json` : null;
}

export function serializeError(error) {
  if (!error) return { name: "Error", message: "Onbekende fout" };
  return {
    name: error.name || "Error",
    message: String(error.message || error),
    code: error.code || error.status || error.statusCode || undefined,
    stack: error.stack ? String(error.stack).split("\n").slice(0, 12).join("\n") : undefined,
    cause: error.cause ? serializeError(error.cause) : undefined,
  };
}

function writeLog(level, event, context, details) {
  const entry = sanitize({
    timestamp: new Date().toISOString(),
    level,
    event,
    ...context,
    ...details,
  });

  const line = `${JSON.stringify(entry)}\n`;
  const logFile = path.join(config.logsDir, `${entry.timestamp.slice(0, 10)}.jsonl`);
  const errorFile = path.join(config.logsDir, `${entry.timestamp.slice(0, 10)}-errors.jsonl`);

  const consoleMethod = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  consoleMethod(formatConsole(entry));

  writeQueue = writeQueue
    .then(async () => {
      await fs.mkdir(config.logsDir, { recursive: true });
      await fs.appendFile(logFile, line, "utf8");
      if (level === "error") await fs.appendFile(errorFile, line, "utf8");
      if (entry.requestId && shouldUpdateDiagnosticReport(entry)) {
        await updateDiagnosticReport(entry);
      }
    })
    .catch((error) => {
      console.error(`[LOGGER_WRITE_FAILED] ${error.message}`);
    });

  return writeQueue;
}

async function updateDiagnosticReport(entry) {
  const requestId = safeIdentifier(entry.requestId);
  const existing = diagnosticReports.get(requestId) || createDiagnosticReport(entry);
  applyEntryToReport(existing, entry);
  diagnosticReports.set(requestId, existing);

  const reportDir = path.join(config.logsDir, "requests");
  const reportPath = path.join(reportDir, `${requestId}.json`);
  await fs.mkdir(reportDir, { recursive: true });
  const formattedReport = `${JSON.stringify(existing, null, 2)}\n`;
  await fs.writeFile(reportPath, formattedReport, "utf8");
  await fs.writeFile(path.join(reportDir, "latest.json"), formattedReport, "utf8");
}

function createDiagnosticReport(entry) {
  return {
    uitleg: "Dit bestand wordt na elke verwerkingsstap bijgewerkt. 'huidigeStap' toont waar de aanvraag het laatst geraakt is.",
    samenvatting: {
      requestId: entry.requestId,
      dossierId: entry.dossierId || null,
      status: "BEZIG",
      huidigeStap: "Aanvraag ontvangen",
      huidigeComponent: "Webserver",
      gestartOp: entry.timestamp,
      laatsteUpdate: entry.timestamp,
      totaleDuurMs: null,
      route: entry.path || null,
      httpStatus: null,
    },
    waarLooptHetVast: null,
    aandachtspunten: [],
    bestanden: {
      ontvangen: [],
      duplicaten: [],
      verwerkt: [],
      mislukt: [],
    },
    externeDiensten: {
      anthropic: {
        status: "NIET_GESTART",
        model: null,
        duurMs: null,
        inputTokens: null,
        outputTokens: null,
        anthropicRequestId: null,
      },
    },
    excelOutput: {
      status: "NIET_GESTART",
      bestand: null,
      grootteBytes: null,
      duurMs: null,
    },
    tijdlijn: [],
    technischeContext: {
      service: entry.service || "winsol-calculatie-agent",
      logFormaatVersie: 1,
      ruweDaglog: `logs/${entry.timestamp.slice(0, 10)}.jsonl`,
      ruweFoutlog: `logs/${entry.timestamp.slice(0, 10)}-errors.jsonl`,
    },
  };
}

function applyEntryToReport(report, entry) {
  const eventInfo = describeEvent(entry);
  report.samenvatting.dossierId = entry.dossierId || report.samenvatting.dossierId;
  report.samenvatting.laatsteUpdate = entry.timestamp;
  report.samenvatting.huidigeStap = eventInfo.step;
  report.samenvatting.huidigeComponent = eventInfo.component;
  report.samenvatting.route = entry.path || report.samenvatting.route;
  report.samenvatting.totaleDuurMs = Math.max(
    0,
    new Date(entry.timestamp).getTime() - new Date(report.samenvatting.gestartOp).getTime(),
  );

  report.tijdlijn.push({
    tijdstip: entry.timestamp,
    niveau: levelLabel(entry.level),
    stap: eventInfo.step,
    component: eventInfo.component,
    resultaat: eventInfo.result,
    boodschap: eventInfo.message,
    duurMs: entry.durationMs ?? null,
    details: diagnosticDetails(entry),
  });

  updateFileSummary(report, entry);
  updateAnthropicSummary(report, entry);
  updateWorkbookSummary(report, entry);

  if (entry.level === "warn") {
    const blockingWarning = isBlockingWarning(entry.event);
    const warning = buildIssue(entry, eventInfo, blockingWarning);
    addUniqueIssue(report.aandachtspunten, warning);
    if (blockingWarning) report.waarLooptHetVast = warning;
  }

  if (entry.level === "error") {
    const issue = buildIssue(entry, eventInfo, true);
    report.waarLooptHetVast = issue;
    addUniqueIssue(report.aandachtspunten, issue);
    if (!isRecoverableError(entry.event)) report.samenvatting.status = "MISLUKT";
    else if (report.samenvatting.status === "BEZIG") report.samenvatting.status = "BEZIG_MET_FOUTEN";
  }

  if (entry.event === "http.request.completed") {
    report.samenvatting.httpStatus = entry.statusCode;
    report.samenvatting.totaleDuurMs = entry.durationMs ?? report.samenvatting.totaleDuurMs;
    if (report.samenvatting.status === "MISLUKT") {
      // Een succesvolle technische ontvangst van een foutmelding maakt de oorspronkelijke fout niet succesvol.
    } else if (entry.statusCode >= 500) report.samenvatting.status = "MISLUKT";
    else if (entry.statusCode >= 400) report.samenvatting.status = "AFGEWEZEN";
    else if (report.aandachtspunten.length) report.samenvatting.status = "VOLTOOID_MET_AANDACHTSPUNTEN";
    else report.samenvatting.status = "VOLTOOID";
  }
}

function shouldUpdateDiagnosticReport(entry) {
  if (diagnosticReports.has(safeIdentifier(entry.requestId))) return true;
  if (entry.dossierId) return true;
  if (["/api/analyze", "/api/generate", "/api/client-error"].includes(entry.path)) return true;
  return /^(analysis|generation|dossier|document|msg|anthropic|extraction|workbook|client)\./.test(entry.event);
}

function describeEvent(entry) {
  const descriptions = {
    "http.request.started": ["Aanvraag ontvangen", "Webserver", "GESTART", `${entry.method} ${entry.path} is ontvangen.`],
    "http.request.completed": ["Aanvraag afgerond", "Webserver", entry.statusCode < 400 ? "GELUKT" : "MISLUKT", `De server antwoordde met HTTP ${entry.statusCode}.`],
    "analysis.started": ["Upload verwerken", "Dossieranalyse", "GESTART", `${entry.fileCount} bestand(en) ontvangen voor analyse.`],
    "analysis.completed": ["Analyse afgerond", "Dossieranalyse", "GELUKT", `Analyse voltooid via ${entry.mode || "onbekende modus"}.`],
    "analysis.failed": ["Dossier analyseren", "Dossieranalyse", "MISLUKT", "De algemene dossieranalyse is gestopt."],
    "analysis.validation.failed": ["Invoer controleren", "Validatie", "MISLUKT", validationMessage(entry.reason)],
    "dossier.build.started": ["Dossier inventariseren", "Bestandsverwerking", "GESTART", "Bestanden en MSG-bijlagen worden geïnventariseerd."],
    "dossier.build.completed": ["Dossier inventariseren", "Bestandsverwerking", entry.errorCount ? "GEDEELTELIJK" : "GELUKT", `${entry.documentCount} document(en) geïnventariseerd; ${entry.errorCount || 0} fout(en).`],
    "dossier.duplicate.detected": ["Duplicaten controleren", "Bestandsverwerking", "GELUKT", `${entry.fileName} is een duplicaat en wordt niet dubbel verwerkt.`],
    "msg.attachments.extracted": ["MSG-bijlagen uitlezen", "MSG-parser", "GELUKT", `${entry.attachmentCount} bijlage(n) uit ${entry.fileName} gehaald.`],
    "msg.attachments.failed": ["MSG-bijlagen uitlezen", "MSG-parser", "MISLUKT", `Bijlagen uit ${entry.fileName} konden niet worden gelezen.`],
    "document.parse.completed": ["Document uitlezen", parserComponent(entry.type), entry.status === "processed" ? "GELUKT" : "OVERGESLAGEN", `${entry.fileName} is verwerkt als ${entry.type}.`],
    "document.parse.failed": ["Document uitlezen", parserComponent(entry.type || entry.extension), "MISLUKT", `${entry.fileName} kon niet worden uitgelezen.`],
    "extraction.local_fallback": ["Gegevens zoeken", "Lokale extractieregels", "WAARSCHUWING", "Anthropic is overgeslagen; lokale regels worden gebruikt."],
    "anthropic.request.started": ["AI-extractie uitvoeren", "Anthropic API", "GESTART", `Aanvraag naar ${entry.model} gestart.`],
    "anthropic.request.completed": ["AI-extractie uitvoeren", "Anthropic API", "GELUKT", `Anthropic-extractie met ${entry.model} voltooid.`],
    "anthropic.request.failed": ["AI-extractie uitvoeren", "Anthropic API", "MISLUKT", "Anthropic kon geen bruikbaar resultaat leveren; lokale fallback wordt gebruikt."],
    "generation.validation.failed": ["Excel-aanvraag controleren", "Validatie", "MISLUKT", "Er ontbreekt een geldig extractieresultaat."],
    "workbook.generation.started": ["Calculatiefiche genereren", "Excel-generator", "GESTART", "De Excel-template wordt geopend en ingevuld."],
    "workbook.generation.completed": ["Calculatiefiche genereren", "Excel-generator", "GELUKT", "De calculatiefiche is succesvol geschreven."],
    "workbook.generation.failed": ["Calculatiefiche genereren", "Excel-generator", "MISLUKT", "De calculatiefiche kon niet worden geschreven."],
    "workbook.download.completed": ["Calculatiefiche downloaden", "Webserver", "GELUKT", "Het Excelbestand is naar de browser gestuurd."],
    "workbook.download.failed": ["Calculatiefiche downloaden", "Webserver", "MISLUKT", "Het Excelbestand kon niet volledig naar de browser worden gestuurd."],
    "workbook.cleanup.failed": ["Tijdelijk bestand opruimen", "Bestandssysteem", "WAARSCHUWING", "Een tijdelijk Excelbestand kon niet worden verwijderd."],
    "http.unhandled_error": ["Aanvraag verwerken", "Webserver", "MISLUKT", "Een niet-afgevangen serverfout trad op."],
    "client.runtime.failed": ["Resultaten in de browser tonen", "Webinterface", "MISLUKT", "De browser kon de ontvangen resultaten niet correct weergeven."],
    "process.unhandled_rejection": ["Achtergrondtaak uitvoeren", "Node.js-proces", "MISLUKT", "Een Promise-fout werd niet afgehandeld."],
    "process.uncaught_exception": ["Serverproces uitvoeren", "Node.js-proces", "MISLUKT", "Een kritieke fout heeft het serverproces gestopt."],
  };
  const [step, component, result, message] = descriptions[entry.event] || [
    entry.event,
    "Applicatie",
    entry.level === "error" ? "MISLUKT" : entry.level === "warn" ? "WAARSCHUWING" : "INFO",
    entry.event,
  ];
  return { step, component, result, message };
}

function buildIssue(entry, eventInfo, blocking) {
  const guidance = diagnose(entry);
  return {
    blokkerend: blocking && !isRecoverableError(entry.event),
    tijdstip: entry.timestamp,
    stap: eventInfo.step,
    component: eventInfo.component,
    boodschapVoorGebruiker: eventInfo.message,
    technischeFout: entry.error?.message || entry.errorMessage || entry.reason || null,
    foutcode: entry.error?.code || entry.errorCode || null,
    betrokkenBestand: entry.fileName || entry.outputName || null,
    vermoedelijkeOorzaken: guidance.causes,
    aanbevolenActiesVoorIT: guidance.actions,
    technischeReferentie: {
      requestId: entry.requestId,
      dossierId: entry.dossierId || null,
      anthropicRequestId: entry.anthropicRequestId || null,
      event: entry.event,
    },
  };
}

function diagnose(entry) {
  const message = `${entry.error?.message || ""} ${entry.reason || ""}`.toLowerCase();

  if (entry.event === "document.parse.failed" && entry.extension === ".pdf") {
    return {
      causes: [
        "Het bestand is beschadigd, onvolledig of geen echte PDF.",
        "De PDF is beveiligd met een wachtwoord.",
        "De PDF-structuur wordt niet ondersteund door de huidige parser.",
      ],
      actions: [
        "Open het bestand handmatig in Adobe Acrobat of de browser om te controleren of het geldig is.",
        "Sla het bestand opnieuw op als gewone, onbeveiligde PDF.",
        "Controleer of de bestandsgrootte en extensie overeenkomen.",
        "Gebruik requestId en documentId om de parserfout in de ruwe foutlog terug te vinden.",
      ],
    };
  }

  if (entry.event === "document.parse.failed" && [".xlsx", ".xlsm"].includes(entry.extension)) {
    return {
      causes: [
        "Het Excelbestand is beschadigd of gebruikt een niet-ondersteunde structuur.",
        "Het bestand is versleuteld of met een wachtwoord beveiligd.",
      ],
      actions: [
        "Open het bestand in Excel en gebruik 'Openen en herstellen'.",
        "Bewaar een nieuwe kopie als XLSX of XLSM zonder wachtwoord.",
        "Controleer in de foutlog welke workbook-parsermelding werd gegeven.",
      ],
    };
  }

  if (entry.event.startsWith("msg.")) {
    return {
      causes: [
        "Het MSG-bestand is beschadigd of onvolledig geëxporteerd.",
        "De mail bevat een bijlagetype dat de MSG-parser niet kan uitlezen.",
      ],
      actions: [
        "Exporteer de originele Outlook-mail opnieuw als MSG.",
        "Upload belangrijke bijlagen ook los naast het MSG-bestand.",
        "Controleer de bestandsnaam en grootte in het diagnoseverslag.",
      ],
    };
  }

  if (entry.event === "anthropic.request.failed") {
    const causes = [
      "De Anthropic API-key is ongeldig of heeft onvoldoende rechten.",
      "Het ingestelde model is niet beschikbaar voor dit account.",
      "Er is een netwerk-, rate-limit- of kredietprobleem.",
      "Anthropic gaf geen resultaat volgens het verwachte schema.",
    ];
    if (message.includes("rate") || entry.error?.code === 429) causes.unshift("De API-rate-limit is bereikt.");
    return {
      causes,
      actions: [
        "Controleer ANTHROPIC_API_KEY en ANTHROPIC_MODEL in .env.",
        "Controleer internettoegang en het Anthropic-dashboard op quota of krediet.",
        "Zoek de anthropicRequestId op bij Anthropic support wanneer die aanwezig is.",
        "Controleer of de lokale fallbackresultaten voldoende zijn om verder te werken.",
      ],
    };
  }

  if (entry.event.includes("workbook") || entry.event === "generation.failed") {
    return {
      causes: [
        "De Excel-template ontbreekt, is beschadigd of kan niet worden geopend.",
        "De applicatie heeft geen schrijfrechten in de Generated-map.",
        "De aangeleverde extractiedata bevat een onverwachte structuur.",
      ],
      actions: [
        "Controleer of Output/Calculatiefiche.xlsx bestaat en handmatig opent.",
        "Controleer schrijf- en leesrechten op Output en Generated.",
        "Controleer de stacktrace in de ruwe foutlog vanaf workbook.generation.failed.",
      ],
    };
  }

  if (entry.event.includes("validation")) {
    return {
      causes: [validationMessage(entry.reason)],
      actions: [
        "Controleer of een MSG-mail én minstens één ondersteunend document zijn toegevoegd.",
        "Voer eerst een nieuwe analyse uit voordat een calculatiefiche wordt gegenereerd.",
      ],
    };
  }

  if (entry.event === "client.runtime.failed") {
    return {
      causes: [
        "Een JavaScript-fout in de webinterface.",
        "Een variabele overschrijft mogelijk een browser-API zoals window of document.",
        "De browser gebruikt mogelijk een verouderde gecachete versie van app.js.",
      ],
      actions: [
        "Open de browserconsole en controleer de eerste fout en bronregel.",
        "Controleer source, line en column in dit diagnoseverslag.",
        "Zoek in public/app.js naar variabelen met namen zoals document, window of event.",
        "Herlaad na de codefix met Cmd+Shift+R om de JavaScript-cache te vernieuwen.",
      ],
    };
  }

  if (entry.event === "extraction.local_fallback") {
    return {
      causes: ["De Anthropic API-key ontbreekt of AI-extractie is bewust uitgeschakeld."],
      actions: [
        "Controleer ANTHROPIC_API_KEY in .env.",
        "Herstart de lokale server na een wijziging aan .env.",
        "Controleer de resultaten extra zorgvuldig omdat lokale regels beperkter zijn.",
      ],
    };
  }

  return {
    causes: ["De exacte oorzaak staat in technischeFout en in de ruwe foutlog."],
    actions: [
      "Zoek alle regels met dezelfde requestId in de ruwe daglog.",
      "Bekijk de laatste geslaagde stap vóór deze fout.",
      "Controleer de stacktrace en betrokken bestandsnaam.",
      "Reproduceer met hetzelfde dossier en noteer tijdstip en requestId.",
    ],
  };
}

function updateFileSummary(report, entry) {
  if (entry.event === "dossier.build.started") {
    report.bestanden.ontvangen = entry.uploadedFiles || [];
  }
  if (entry.event === "dossier.duplicate.detected") {
    report.bestanden.duplicaten.push({
      bestand: entry.fileName,
      duplicaatVan: entry.originalFileName,
    });
  }
  if (entry.event === "document.parse.completed") {
    report.bestanden.verwerkt.push({
      documentId: entry.documentId,
      bestand: entry.fileName,
      type: entry.type,
      status: entry.status,
      grootteBytes: entry.size,
      tekensUitgelezen: entry.extractedCharacters,
      duurMs: entry.durationMs,
      waarschuwing: entry.warning || null,
    });
  }
  if (entry.event === "document.parse.failed") {
    report.bestanden.mislukt.push({
      documentId: entry.documentId,
      bestand: entry.fileName,
      extensie: entry.extension,
      grootteBytes: entry.size,
      fout: entry.error?.message || null,
    });
  }
}

function updateAnthropicSummary(report, entry) {
  if (entry.event === "anthropic.request.started") {
    report.externeDiensten.anthropic.status = "BEZIG";
    report.externeDiensten.anthropic.model = entry.model;
  }
  if (entry.event === "anthropic.request.completed") {
    Object.assign(report.externeDiensten.anthropic, {
      status: "GELUKT",
      model: entry.model,
      duurMs: entry.durationMs ?? null,
      inputTokens: entry.inputTokens ?? null,
      outputTokens: entry.outputTokens ?? null,
      anthropicRequestId: entry.anthropicRequestId || null,
    });
  }
  if (entry.event === "anthropic.request.failed") {
    report.externeDiensten.anthropic.status = "MISLUKT_FALLBACK_ACTIEF";
    report.externeDiensten.anthropic.model = entry.model || null;
    report.externeDiensten.anthropic.duurMs = entry.durationMs ?? null;
  }
  if (entry.event === "extraction.local_fallback") {
    report.externeDiensten.anthropic.status = "NIET_GEBRUIKT";
  }
}

function updateWorkbookSummary(report, entry) {
  if (entry.event === "workbook.generation.started") {
    report.excelOutput.status = "BEZIG";
    report.excelOutput.bestand = entry.outputPath || null;
  }
  if (entry.event === "workbook.generation.completed") {
    report.excelOutput.status = "AANGEMAAKT";
    report.excelOutput.bestand = entry.outputPath || null;
    report.excelOutput.grootteBytes = entry.outputSize ?? null;
    report.excelOutput.duurMs = entry.durationMs ?? null;
  }
  if (entry.event === "workbook.download.completed") report.excelOutput.status = "GEDOWNLOAD";
  if (entry.event === "workbook.generation.failed" || entry.event === "workbook.download.failed") {
    report.excelOutput.status = "MISLUKT";
  }
}

function diagnosticDetails(entry) {
  const excluded = new Set([
    "timestamp", "level", "event", "service", "requestId", "dossierId",
    "error", "stack", "uploadedFiles",
  ]);
  const details = Object.fromEntries(
    Object.entries(entry).filter(([key, value]) => !excluded.has(key) && value !== undefined),
  );
  if (entry.error) {
    details.fout = {
      type: entry.error.name,
      boodschap: entry.error.message,
      code: entry.error.code || null,
      stacktrace: entry.error.stack || null,
    };
  }
  return Object.keys(details).length ? details : null;
}

function validationMessage(reason) {
  const messages = {
    no_files: "Er zijn geen bestanden ontvangen.",
    missing_email: "Er ontbreekt een MSG/e-mailbestand.",
    missing_supporting_document: "Er ontbreekt minstens één PDF-, Excel- of tekstbijlage.",
    missing_extraction: "Er is geen extractieresultaat beschikbaar voor Excelgeneratie.",
  };
  return messages[reason] || `Validatie is mislukt: ${reason || "onbekende reden"}.`;
}

function parserComponent(type) {
  if (type === "pdf" || type === ".pdf") return "PDF-parser";
  if (type === "excel" || [".xlsx", ".xlsm"].includes(type)) return "Excel-parser";
  if (type === "email" || type === ".msg") return "MSG-parser";
  if (type === "text") return "Tekstparser";
  return "Bestandsparser";
}

function isRecoverableError(event) {
  return ["document.parse.failed", "msg.attachments.failed", "anthropic.request.failed"].includes(event);
}

function isBlockingWarning(event) {
  return ["analysis.validation.failed", "generation.validation.failed"].includes(event);
}

function addUniqueIssue(list, issue) {
  const key = `${issue.stap}|${issue.betrokkenBestand || ""}|${issue.technischeFout || ""}`;
  const exists = list.some((item) =>
    `${item.stap}|${item.betrokkenBestand || ""}|${item.technischeFout || ""}` === key);
  if (!exists) list.push(issue);
}

function levelLabel(level) {
  return {
    debug: "DEBUG",
    info: "INFO",
    warn: "WAARSCHUWING",
    error: "FOUT",
  }[level] || level.toUpperCase();
}

function safeIdentifier(value) {
  return String(value || "onbekend").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120);
}

function sanitize(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return value.slice(0, 3000);
  if (typeof value !== "object") return value;
  if (Buffer.isBuffer(value)) return `[Buffer ${value.length} bytes]`;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);

  if (Array.isArray(value)) return value.slice(0, 100).map((item) => sanitize(item, seen));

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !SENSITIVE_KEYS.test(key))
      .map(([key, item]) => [key, sanitize(item, seen)]),
  );
}

function formatConsole(entry) {
  const reference = entry.requestId || entry.dossierId || "-";
  const duration = entry.durationMs !== undefined ? ` ${entry.durationMs}ms` : "";
  const error = entry.error?.message ? ` · ${entry.error.message}` : "";
  return `${entry.timestamp} ${entry.level.toUpperCase()} [${reference}] ${entry.event}${duration}${error}`;
}

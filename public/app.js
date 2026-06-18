const state = {
  files: [],
  result: null,
  config: null,
  reportingClientError: false,
};

const elements = {
  runtimeStatus: document.querySelector("#runtimeStatus"),
  uploadWorkspace: document.querySelector("#uploadWorkspace"),
  uploadForm: document.querySelector("#uploadForm"),
  fileInput: document.querySelector("#fileInput"),
  dropzone: document.querySelector("#dropzone"),
  selectedFiles: document.querySelector("#selectedFiles"),
  analyzeButton: document.querySelector("#analyzeButton"),
  progressView: document.querySelector("#progressView"),
  progressTitle: document.querySelector("#progressTitle"),
  progressDetail: document.querySelector("#progressDetail"),
  progressSteps: document.querySelectorAll("#progressSteps li"),
  reviewView: document.querySelector("#reviewView"),
  warningStrip: document.querySelector("#warningStrip"),
  warningCount: document.querySelector("#warningCount"),
  warningList: document.querySelector("#warningList"),
  toggleWarnings: document.querySelector("#toggleWarnings"),
  fieldList: document.querySelector("#fieldList"),
  documentList: document.querySelector("#documentList"),
  documentCount: document.querySelector("#documentCount"),
  newDossierButton: document.querySelector("#newDossierButton"),
  generateButton: document.querySelector("#generateButton"),
  toast: document.querySelector("#toast"),
};

initialize();

async function initialize() {
  bindEvents();
  bindClientErrorLogging();
  try {
    const response = await fetch("/api/config");
    state.config = await response.json();
    elements.runtimeStatus.classList.add("ready");
    elements.runtimeStatus.querySelector("span:last-child").textContent = state.config.hasAnthropicKey
      ? `Anthropic · ${state.config.model}`
      : "Lokale fallback · API-key ontbreekt";
  } catch {
    elements.runtimeStatus.querySelector("span:last-child").textContent = "Server niet bereikbaar";
  }
}

function bindEvents() {
  elements.fileInput.addEventListener("change", () => setFiles([...elements.fileInput.files]));
  elements.uploadForm.addEventListener("submit", analyzeDossier);
  elements.newDossierButton.addEventListener("click", resetApp);
  elements.generateButton.addEventListener("click", generateWorkbook);
  elements.toggleWarnings.addEventListener("click", () => {
    elements.warningList.hidden = !elements.warningList.hidden;
    elements.toggleWarnings.textContent = elements.warningList.hidden
      ? "Bekijk waarschuwingen"
      : "Verberg waarschuwingen";
  });

  ["dragenter", "dragover"].forEach((eventName) => {
    elements.dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      elements.dropzone.classList.add("dragging");
    });
  });
  ["dragleave", "drop"].forEach((eventName) => {
    elements.dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      elements.dropzone.classList.remove("dragging");
    });
  });
  elements.dropzone.addEventListener("drop", (event) => setFiles([...event.dataTransfer.files]));
}

function setFiles(files) {
  state.files = files;
  elements.selectedFiles.replaceChildren();
  if (!files.length) {
    const empty = document.createElement("p");
    empty.textContent = "Nog geen bestanden geselecteerd.";
    elements.selectedFiles.append(empty);
    elements.analyzeButton.disabled = true;
    return;
  }

  files.forEach((file) => {
    const row = document.createElement("div");
    row.className = "file-chip";
    const name = document.createElement("span");
    name.textContent = file.name;
    const size = document.createElement("span");
    size.textContent = formatBytes(file.size);
    row.append(name, size);
    elements.selectedFiles.append(row);
  });
  elements.analyzeButton.disabled = false;
}

async function analyzeDossier(event) {
  event.preventDefault();
  if (!state.files.length) return;

  showView("progress");
  cycleProgress();
  const formData = new FormData();
  state.files.forEach((file) => formData.append("files", file));

  try {
    const response = await fetch("/api/analyze", { method: "POST", body: formData });
    const result = await readResponse(response);
    if (!response.ok) throw apiError(result);
    state.result = result;
    renderReview(result);
    showView("review");
  } catch (error) {
    showView("upload");
    showToast(error.message || "Analyse mislukt.");
  }
}

function cycleProgress() {
  const messages = [
    ["Bestanden inventariseren…", "Dubbele bestanden en MSG-bijlagen worden herkend."],
    ["Tekst en tabellen uitlezen…", "De agent verwerkt mail, PDF en Excel elk op hun eigen manier."],
    ["Kerngegevens zoeken…", "Alleen relevante tekst wordt naar het taalmodel gestuurd."],
    ["Bronnen controleren…", "Elke voorgestelde waarde moet naar bewijs terugwijzen."],
  ];
  let index = 0;
  const timer = setInterval(() => {
    if (!elements.progressView.hidden) {
      index = Math.min(index + 1, messages.length - 1);
      elements.progressTitle.textContent = messages[index][0];
      elements.progressDetail.textContent = messages[index][1];
      elements.progressSteps.forEach((step, stepIndex) => {
        step.classList.toggle("active", stepIndex <= index);
      });
    } else {
      clearInterval(timer);
    }
  }, 1300);
}

function renderReview(result) {
  renderWarnings(result.extraction.warnings || []);
  renderFields(result.extraction.fields);
  renderDocuments(result.documents);
}

function renderWarnings(warnings) {
  elements.warningList.replaceChildren();
  elements.warningStrip.hidden = warnings.length === 0;
  elements.warningCount.textContent = `${warnings.length} ${warnings.length === 1 ? "waarschuwing" : "waarschuwingen"}`;
  warnings.forEach((warning) => {
    const item = document.createElement("li");
    item.textContent = `— ${warning}`;
    elements.warningList.append(item);
  });
}

function renderFields(fields) {
  elements.fieldList.replaceChildren();
  for (const definition of state.config.fields) {
    const field = fields[definition.key];
    const row = document.createElement("section");
    row.className = "field-row";

    const meta = document.createElement("div");
    meta.className = "field-meta";
    const label = document.createElement("label");
    label.htmlFor = `field-${definition.key}`;
    label.textContent = definition.label;
    const help = document.createElement("p");
    help.textContent = definition.help;
    meta.append(label, help);

    const content = document.createElement("div");
    const input = document.createElement("textarea");
    input.className = "field-input";
    input.id = `field-${definition.key}`;
    input.rows = ["location", "executionPeriod", "color"].includes(definition.key)
      ? 2
      : ["windowTypeAreas", "uwValues"].includes(definition.key) ? 5 : 1;
    input.value = Array.isArray(field.value) ? field.value.join(" + ") : field.value || "";
    input.placeholder = "Niet gevonden";
    input.addEventListener("input", () => updateField(definition.key, input.value));

    const statusLine = document.createElement("div");
    statusLine.className = "field-status-line";
    const badge = document.createElement("span");
    badge.className = `status-badge ${field.status}`;
    badge.textContent = `${statusLabel(field.status)} · ${field.confidence}`;
    statusLine.append(badge);

    const sources = document.createElement("div");
    sources.className = "source-list";
    sources.hidden = true;
    if (field.sources?.length) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "source-toggle";
      toggle.textContent = `${field.sources.length} ${field.sources.length === 1 ? "bron" : "bronnen"} bekijken`;
      toggle.addEventListener("click", () => {
        sources.hidden = !sources.hidden;
        toggle.textContent = sources.hidden ? "Bronnen bekijken" : "Bronnen verbergen";
      });
      statusLine.append(toggle);

      field.sources.forEach((source) => {
        const item = document.createElement("div");
        item.className = "source-item";
        const title = document.createElement("strong");
        title.textContent = `${source.fileName}${source.location ? ` · ${source.location}` : ""}`;
        const quote = document.createElement("blockquote");
        quote.textContent = `“${source.quote}”`;
        item.append(title, quote);
        sources.append(item);
      });
    } else {
      const noSource = document.createElement("span");
      noSource.className = "source-toggle";
      noSource.textContent = "Geen bron gevonden";
      statusLine.append(noSource);
    }

    content.append(input, statusLine, sources);
    row.append(meta, content);
    elements.fieldList.append(row);
  }
}

function updateField(key, value) {
  const field = state.result.extraction.fields[key];
  if (key === "materials") {
    field.value = value
      .split(/[+,/]/)
      .map((item) => item.trim().toUpperCase())
      .map((item) => item === "ALUMINIUM" ? "ALU" : item)
      .filter((item) => ["PVC", "ALU"].includes(item));
  } else {
    field.value = value.trim();
  }
  if (value.trim() && field.status === "missing") field.status = "needs_review";
}

function renderDocuments(documents) {
  elements.documentList.replaceChildren();
  elements.documentCount.textContent = `${documents.length} ${documents.length === 1 ? "bestand" : "bestanden"}`;
  documents.forEach((dossierDocument) => {
    const item = document.createElement("div");
    item.className = "document-item";
    const name = document.createElement("strong");
    name.textContent = dossierDocument.fileName;
    const info = document.createElement("p");
    info.textContent = `${dossierDocument.type} · ${formatBytes(dossierDocument.size)} · ${dossierDocument.status}`;
    item.append(name, info);
    if (dossierDocument.warning) {
      const warning = document.createElement("p");
      warning.className = "document-warning";
      warning.textContent = dossierDocument.warning;
      item.append(warning);
    }
    elements.documentList.append(item);
  });
}

async function generateWorkbook() {
  elements.generateButton.disabled = true;
  elements.generateButton.querySelector("span").textContent = "Excel genereren…";
  try {
    const response = await fetch("/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dossierId: state.result.dossierId,
        extraction: state.result.extraction,
        documents: state.result.documents,
      }),
    });
    if (!response.ok) {
      const error = await readResponse(response);
      throw apiError(error);
    }
    const blob = await response.blob();
    const disposition = response.headers.get("content-disposition") || "";
    const filenameMatch = disposition.match(/filename="?([^"]+)"?/i);
    const filename = filenameMatch?.[1] || "Calculatiefiche.xlsx";
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast("Calculatiefiche werd gegenereerd.");
  } catch (error) {
    showToast(error.message || "Excel genereren mislukt.");
  } finally {
    elements.generateButton.disabled = false;
    elements.generateButton.querySelector("span").textContent = "Genereer calculatiefiche";
  }
}

function showView(view) {
  elements.uploadWorkspace.hidden = view !== "upload";
  elements.progressView.hidden = view !== "progress";
  elements.reviewView.hidden = view !== "review";
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function resetApp() {
  state.files = [];
  state.result = null;
  elements.fileInput.value = "";
  setFiles([]);
  elements.warningList.hidden = true;
  showView("upload");
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  setTimeout(() => elements.toast.classList.remove("visible"), 3200);
}

function statusLabel(status) {
  return {
    found: "Gevonden",
    missing: "Niet gevonden",
    ambiguous: "Ambigu",
    conflict: "Conflict",
    needs_review: "Controleren",
  }[status] || status;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function readResponse(response) {
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) return response.json();
  return {
    error: "Onverwacht antwoord van de server.",
    detail: await response.text(),
    referenceId: response.headers.get("x-request-id"),
  };
}

function apiError(payload) {
  const message = payload.detail || payload.error || "De aanvraag is mislukt.";
  const reference = payload.referenceId ? ` Referentie: ${payload.referenceId}` : "";
  const report = payload.diagnosticReport ? ` Diagnose: ${payload.diagnosticReport}` : "";
  return new Error(`${message}${reference}${report}`);
}

function bindClientErrorLogging() {
  window.addEventListener("error", (event) => {
    reportClientError({
      type: "window.error",
      message: event.message,
      stack: event.error?.stack || "",
      source: event.filename || "",
      line: event.lineno || null,
      column: event.colno || null,
    });
  });

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    reportClientError({
      type: "unhandledrejection",
      message: reason?.message || String(reason || "Onbekende Promise-fout"),
      stack: reason?.stack || "",
    });
  });
}

async function reportClientError(error) {
  if (state.reportingClientError) return;
  state.reportingClientError = true;
  try {
    await fetch("/api/client-error", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(state.result?.requestId ? { "x-parent-request-id": state.result.requestId } : {}),
      },
      body: JSON.stringify({
        ...error,
        page: window.location.pathname,
        dossierId: state.result?.dossierId || null,
        parentRequestId: state.result?.requestId || null,
        userAgent: navigator.userAgent,
      }),
    });
  } catch {
    // Vermijd een logging-lus wanneer zelfs de foutlogger niet bereikbaar is.
  } finally {
    state.reportingClientError = false;
  }
}

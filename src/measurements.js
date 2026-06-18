const HEADER_ALIASES = {
  type: [/^type$/, /raamtype/, /elementtype/, /typologie/],
  quantity: [/^aantal$/, /hoeveelheid/, /^qty$/, /stuks/],
  width: [/^breedte(?:\s*\[.*\])?$/, /^lengte(?:\s*\[.*\])?$/, /^width(?:\s*\[.*\])?$/],
  height: [/^hoogte(?:\s*\[.*\])?$/, /^height(?:\s*\[.*\])?$/],
  area: [/^opp(?:ervlakte)?\.?(?:\s*\[.*\])?$/, /oppervlakte/, /^area(?:\s*\[.*\])?$/],
  material: [/^materiaal$/, /^profiel(?:en)?(?:\s+.*)?$/, /materiaal.*profiel/],
};

const AREA_CONFLICT_TOLERANCE_M2 = 0.1;

export function analyzeMeasurementWorkbook(workbook) {
  const candidates = [];
  const explicitTotals = [];

  for (const sheet of workbook.worksheets) {
    explicitTotals.push(...findExplicitAreaTotals(sheet));
    candidates.push(...findMeasurementTables(sheet));
  }

  candidates.sort((left, right) => right.score - left.score);
  const selected = candidates[0] || null;
  if (!selected) {
    return {
      status: "missing",
      candidates: [],
      explicitTotals,
      warnings: ["Geen betrouwbare meetstaattabel met type, aantal, breedte/lengte en hoogte gevonden."],
    };
  }

  const comparableCandidates = candidates.filter((candidate) =>
    candidate !== selected
    && candidate.rowCount >= 2
    && Math.abs(candidate.pieces - selected.pieces) <= Math.max(2, selected.pieces * 0.05)
    && Math.abs(candidate.computedTotalM2 - selected.computedTotalM2) > AREA_CONFLICT_TOLERANCE_M2
  );
  const relevantExplicitTotals = explicitTotals.filter((total) =>
    Math.abs(total.valueM2 - selected.computedTotalM2) <= Math.max(25, selected.computedTotalM2 * 0.2)
  );
  const conflictingTotals = relevantExplicitTotals.filter((total) =>
    Math.abs(total.valueM2 - selected.computedTotalM2) > AREA_CONFLICT_TOLERANCE_M2
  );

  const warnings = [...selected.warnings];
  if (conflictingTotals.length) {
    warnings.push(
      `Berekend totaal ${formatM2(selected.computedTotalM2)} m² wijkt af van expliciet totaal/de totalen ${conflictingTotals.map((item) => `${formatM2(item.valueM2)} m² (${item.sheetName}!${item.cell})`).join(", ")}.`,
    );
  }
  if (comparableCandidates.length) {
    warnings.push(
      `Andere mogelijke meetstaattabel(len) geven een afwijkend totaal: ${comparableCandidates.slice(0, 3).map((item) => `${item.sheetName}: ${formatM2(item.computedTotalM2)} m²`).join(", ")}.`,
    );
  }

  let status = "found";
  if (selected.mappingConfidence !== "high") status = "needs_review";
  if (conflictingTotals.length || comparableCandidates.length) status = "conflict";

  return {
    status,
    confidence: status === "found" ? "high" : selected.mappingConfidence === "low" ? "low" : "medium",
    selected,
    candidates: candidates.slice(0, 5),
    explicitTotals: relevantExplicitTotals,
    warnings,
  };
}

function findMeasurementTables(sheet) {
  const candidates = [];
  const rowLimit = Math.min(sheet.actualRowCount || sheet.rowCount, 10_000);
  const columnLimit = Math.min(sheet.actualColumnCount || sheet.columnCount, 80);

  for (let rowNumber = 1; rowNumber <= rowLimit; rowNumber += 1) {
    const mapping = {};
    const headers = {};
    for (let columnNumber = 1; columnNumber <= columnLimit; columnNumber += 1) {
      const value = cellText(sheet.getRow(rowNumber).getCell(columnNumber));
      if (!value) continue;
      const kind = classifyHeader(value);
      if (kind && mapping[kind] === undefined) {
        mapping[kind] = columnNumber;
        headers[kind] = value;
      }
    }

    if (![mapping.type, mapping.quantity, mapping.width, mapping.height].every(Number.isInteger)) continue;
    const candidate = readMeasurementTable(sheet, rowNumber, mapping, headers, rowLimit);
    if (candidate.rowCount > 0) candidates.push(candidate);
  }

  return candidates;
}

function readMeasurementTable(sheet, headerRow, mapping, headers, rowLimit) {
  const widthUnit = dimensionUnit(headers.width);
  const heightUnit = dimensionUnit(headers.height);
  const warnings = [];
  let mappingConfidence = "high";
  if (!widthUnit || !heightUnit) {
    mappingConfidence = "low";
    warnings.push("Eenheid van breedte/lengte of hoogte ontbreekt in de kolomkop.");
  } else if (widthUnit !== heightUnit) {
    mappingConfidence = "medium";
    warnings.push(`Breedte/lengte en hoogte gebruiken verschillende eenheden (${widthUnit} en ${heightUnit}).`);
  }

  const byType = new Map();
  const byMaterial = new Map();
  let computedTotalM2 = 0;
  let pieces = 0;
  let rowCount = 0;
  let consecutiveInvalidRows = 0;

  for (let rowNumber = headerRow + 1; rowNumber <= rowLimit; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    const type = cellText(row.getCell(mapping.type));
    const quantityText = cellText(row.getCell(mapping.quantity));
    const widthText = cellText(row.getCell(mapping.width));
    const heightText = cellText(row.getCell(mapping.height));
    if (rowCount > 0
      && classifyHeader(type) === "type"
      && classifyHeader(quantityText) === "quantity"
      && classifyHeader(widthText) === "width"
      && classifyHeader(heightText) === "height") {
      break;
    }
    const quantity = numericCell(row.getCell(mapping.quantity));
    const width = numericCell(row.getCell(mapping.width));
    const height = numericCell(row.getCell(mapping.height));

    if (!type || !(quantity > 0) || !(width > 0) || !(height > 0)) {
      consecutiveInvalidRows += 1;
      if (consecutiveInvalidRows >= 20 && rowCount > 0) break;
      continue;
    }
    consecutiveInvalidRows = 0;

    const widthScale = unitScale(widthUnit, width);
    const heightScale = unitScale(heightUnit, height);
    if (!widthScale || !heightScale) {
      mappingConfidence = "low";
      continue;
    }

    const areaM2 = quantity * width * widthScale * height * heightScale;
    if (!Number.isFinite(areaM2) || areaM2 <= 0 || areaM2 > 100_000) continue;

    const normalizedType = normalizeType(type);
    const material = mapping.material ? cellText(row.getCell(mapping.material)) : "";
    accumulate(byType, normalizedType, { pieces: quantity, areaM2, material });
    if (material) accumulate(byMaterial, normalizeMaterial(material), { pieces: quantity, areaM2 });
    computedTotalM2 += areaM2;
    pieces += quantity;
    rowCount += 1;
  }

  const breakdown = [...byType.entries()]
    .map(([type, item]) => ({
      type,
      pieces: item.pieces,
      areaM2: item.areaM2,
      materials: [...item.materials].filter(Boolean),
    }))
    .sort((left, right) => naturalCompare(left.type, right.type));
  const materialBreakdown = [...byMaterial.entries()]
    .map(([material, item]) => ({ material, pieces: item.pieces, areaM2: item.areaM2 }))
    .sort((left, right) => naturalCompare(left.material, right.material));

  return {
    sheetName: sheet.name,
    headerRow,
    headerQuote: Object.values(headers).join(" | "),
    columns: mapping,
    headers,
    rowCount,
    pieces,
    computedTotalM2,
    breakdown,
    materialBreakdown,
    mappingConfidence,
    warnings,
    score: rowCount
      + breakdown.length * 5
      + (breakdown.length / rowCount) * 200
      + (mapping.area ? 8 : 0)
      + (mapping.material ? 6 : 0)
      + (mappingConfidence === "high" ? 10 : 0),
  };
}

function findExplicitAreaTotals(sheet) {
  const totals = [];
  const rowLimit = Math.min(sheet.actualRowCount || sheet.rowCount, 10_000);
  const columnLimit = Math.min(sheet.actualColumnCount || sheet.columnCount, 80);

  for (let rowNumber = 1; rowNumber <= rowLimit; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    for (let columnNumber = 1; columnNumber <= columnLimit; columnNumber += 1) {
      const cell = row.getCell(columnNumber);
      const value = numericCell(cell);
      if (!(value > 0)) continue;

      const context = [];
      for (let offset = -2; offset <= 2; offset += 1) {
        const nearbyColumn = columnNumber + offset;
        if (nearbyColumn < 1 || nearbyColumn > columnLimit) continue;
        const nearby = row.getCell(nearbyColumn);
        if (nearby) context.push(cellText(nearby));
      }
      const contextText = context.filter(Boolean).join(" ");
      const formulaText = String(cell.formula || "");
      const hasAreaUnit = /m[²2]/i.test(contextText) || /opp|oppervlakte/i.test(contextText + formulaText);
      const isTotal = /totaal|totals|som|sum/i.test(contextText + formulaText);
      if (!hasAreaUnit || !isTotal) continue;

      totals.push({
        sheetName: sheet.name,
        cell: cell.address,
        valueM2: value,
        quote: contextText,
      });
    }
  }
  return deduplicateTotals(totals);
}

function classifyHeader(value) {
  const normalized = normalizeHeader(value);
  for (const [kind, patterns] of Object.entries(HEADER_ALIASES)) {
    if (patterns.some((pattern) => pattern.test(normalized))) return kind;
  }
  return null;
}

function normalizeHeader(value) {
  return String(value)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[’']/g, "")
    .trim();
}

function dimensionUnit(header = "") {
  if (/\bmm\b/i.test(header)) return "mm";
  if (/\bcm\b/i.test(header)) return "cm";
  if (/\[\s*m\s*\]|\bmeters?\b/i.test(header)) return "m";
  return null;
}

function unitScale(unit, value) {
  if (unit === "mm") return 0.001;
  if (unit === "cm") return 0.01;
  if (unit === "m") return 1;
  if (value >= 100) return 0.001;
  if (value > 10) return 0.01;
  if (value > 0 && value <= 10) return 1;
  return null;
}

function numericCell(cell) {
  const raw = cell?.formula ? cell.result : cell?.value;
  if (typeof raw === "number") return raw;
  if (typeof raw === "object" && raw !== null && typeof raw.result === "number") return raw.result;
  const text = cellText(cell).replace(/\s/g, "").replace(",", ".");
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function cellText(cell) {
  const raw = cell?.formula && cell.result !== undefined ? cell.result : cell?.value;
  if (raw === null || raw === undefined) return "";
  if (typeof raw === "object") {
    if ("text" in raw) return String(raw.text || "").trim();
    if ("richText" in raw) return raw.richText.map((part) => part.text).join("").trim();
    if ("result" in raw) return String(raw.result ?? "").trim();
  }
  return String(raw).trim();
}

function accumulate(map, key, { pieces, areaM2, material = "" }) {
  const current = map.get(key) || { pieces: 0, areaM2: 0, materials: new Set() };
  current.pieces += pieces;
  current.areaM2 += areaM2;
  if (material) current.materials.add(normalizeMaterial(material));
  map.set(key, current);
}

function normalizeType(value) {
  return String(value).replace(/\s+/g, " ").trim();
}

function normalizeMaterial(value) {
  if (/\bpvc\b/i.test(value)) return "PVC";
  if (/\balu(?:minium)?\b/i.test(value)) return "ALU";
  return String(value).replace(/\s+/g, " ").trim();
}

function naturalCompare(left, right) {
  return left.localeCompare(right, "nl", { numeric: true, sensitivity: "base" });
}

function deduplicateTotals(totals) {
  const seen = new Set();
  return totals.filter((total) => {
    const key = `${total.sheetName}:${total.cell}:${total.valueM2.toFixed(6)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function formatM2(value) {
  return new Intl.NumberFormat("nl-BE", {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  }).format(value);
}

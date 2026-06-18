export const FIELD_DEFINITIONS = [
  {
    key: "contractor",
    label: "Aannemer",
    help: "De aannemer die de prijsaanvraag bij Winsol indient.",
  },
  {
    key: "location",
    label: "Locatie",
    help: "Projectnaam, straat, postcode, gemeente en eventuele blokken/fase.",
  },
  {
    key: "quoteDeadline",
    label: "Offerte uiterlijk",
    help: "Alleen invullen wanneer een deadline expliciet vermeld is.",
  },
  {
    key: "executionPeriod",
    label: "Uitvoering",
    help: "Opmeting en plaatsing blijven onderscheiden in de tekst.",
  },
  {
    key: "projectStatus",
    label: "Projectstatus",
    help: "In uitvoering, aanbesteding, andere offertefase of onbekend.",
  },
  {
    key: "materials",
    label: "Materiaal",
    help: "PVC, aluminium of beide.",
  },
  {
    key: "color",
    label: "Kleur",
    help: "Kleur, RAL/NCS-code, folie, structuur en binnen-/buitenzijde. Onbevestigde opties blijven te controleren.",
  },
  {
    key: "windowTypeAreas",
    label: "Raamtypes en oppervlakte",
    help: "Totaal aantal m² per type, deterministisch berekend uit de herkende meetstaattabel.",
  },
  {
    key: "uwValues",
    label: "Uw-waarde ramen",
    help: "Uw per raam/EPB-eenheid en expliciet gemiddelde. Een EPB-eis is niet hetzelfde als een werkelijk berekende Uw-waarde.",
  },
];

export const EMPTY_FIELD = {
  value: "",
  status: "missing",
  confidence: "low",
  sources: [],
  note: "",
};

export const ALLOWED_STATUSES = new Set([
  "found",
  "missing",
  "ambiguous",
  "conflict",
  "needs_review",
]);

export const ALLOWED_CONFIDENCE = new Set(["high", "medium", "low"]);

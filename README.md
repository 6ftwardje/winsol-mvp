# Winsol Calculatie Agent - lokale MVP

Deze lokale webapp leest een prijsaanvraag met bijlagen en maakt een controleerbare calculatiefiche.

## Wat de MVP doet

De app zoekt momenteel:

1. aannemer;
2. projectlocatie;
3. uiterste offertedatum;
4. opmeting en uitvoerings-/plaatsingsperiode;
5. werk in uitvoering of aanbesteding;
6. PVC en/of aluminium;
7. kleur, inclusief RAL/NCS, folie en binnen-/buitenzijde;
8. raamtypes met totaal aantal m² uit de meetstaat;
9. Uw-waarden per raam/EPB-eenheid en het expliciete gemiddelde uit het EPB-verslag.

De meetstaatberekening gebeurt deterministisch als `som(aantal × breedte/lengte × hoogte)`.
Afwijkende expliciete totalen, onduidelijke klantspecifieke tabellen en ontbrekende Uw-rapporten
worden niet stil ingevuld maar gemarkeerd voor menselijke controle.

Elke gevonden waarde toont:

- status en zekerheid;
- bestandsnaam;
- plaats in de bron;
- letterlijk bewijsfragment.

Na controle kan de gebruiker een Excelbestand genereren op basis van `Output/Calculatiefiche.xlsx`.

## Benodigd

- Node.js 20 of recenter;
- npm;
- een Anthropic API-key;
- lokale toegang tot deze projectmap.

## Eenmalige installatie

Open een terminal in deze map:

```bash
npm install
cp .env.example .env
```

Open daarna `.env` en vul de key in:

```text
ANTHROPIC_API_KEY=de_echte_key
ANTHROPIC_MODEL=claude-haiku-4-5
PORT=8000
```

De key mag nooit in Git, e-mail, screenshots of documentatie worden geplaatst.

## Starten

```bash
npm start
```

Open:

```text
http://localhost:8000
```

## Gebruik

1. Voeg de Outlook `.msg`-mail toe.
2. Voeg ook minstens één PDF, XLSX/XLSM of tekstbijlage toe.
3. Klik op **Analyseer dossier**.
4. Controleer de gevonden waarden en bronnen.
5. Pas waarden aan indien nodig.
6. Klik op **Genereer calculatiefiche**.

Bijlagen die al in het MSG-bestand zitten worden automatisch gevonden. Wanneer dezelfde bestanden ook los worden toegevoegd, verwijdert de app de duplicaten op basis van hun inhoud.

## Kosten beheersen

De standaardconfiguratie gebruikt een Haiku-model, niet het duurste Anthropic-model.

De app:

- haalt tekst en tabellen lokaal uit bestanden;
- stuurt alleen geselecteerde relevante tekst naar Anthropic;
- gebruikt maximaal één AI-aanvraag per dossier;
- valt terug op lokale regels wanneer Anthropic niet beschikbaar is.

Het exacte toegestane model kan in `.env` worden gewijzigd.

## Ondersteunde bestanden

- MSG;
- PDF met tekstlaag;
- XLSX;
- XLSM, zonder macro's uit te voeren;
- TXT, CSV en Markdown.

## Huidige beperkingen

- geen mailboxautomatisering;
- geen SharePoint-downloads;
- geen OCR voor gescande PDF's of afbeeldingen;
- geen oude `.xls`-bestanden;
- klantspecifieke meetstaten zonder herkenbare type/aantal/maat-kolommen vereisen menselijke mapping;
- een EPB-eis wordt niet beschouwd als een werkelijk berekende Uw-waarde;
- geen automatische verzending van offertes;
- geen volledig technische calculatie;
- menselijke controle blijft aanbevolen.

## Testen

```bash
npm test
```

De tests gebruiken synthetische dossiergegevens en controleren onder andere:

- aannemer en projectlocatie;
- ontbrekende offertedeadline;
- uitvoeringsperiode;
- status in uitvoering;
- PVC en ALU;
- kleur;
- m² per raamtype en conflicterende meetstaattotalen;
- onderscheid tussen een Uw-eis en werkelijk gerapporteerde Uw-waarden;
- generatie van een geldige calculatiefiche.

## Foutlogging

Voor iedere aanvraag maakt de app een leesbaar diagnoseverslag:

```text
logs/requests/<requestId>.json
logs/requests/latest.json
```

Open bij een probleem eerst `latest.json`, of gebruik het exacte pad dat in de foutmelding van de browser staat.

Het diagnoseverslag bevat bovenaan:

- `status`: bezig, voltooid, afgewezen of mislukt;
- `huidigeStap`: de laatste stap die de applicatie bereikt heeft;
- `huidigeComponent`: bijvoorbeeld PDF-parser, Anthropic API of Excel-generator;
- `waarLooptHetVast`: belangrijkste fout, vermoedelijke oorzaken en acties voor IT;
- `aandachtspunten`: herstelbare fouten en waarschuwingen;
- `bestanden`: ontvangen, verwerkte, dubbele en mislukte bestanden;
- `externeDiensten`: status, model, duur en tokengebruik van Anthropic;
- `excelOutput`: status van generatie en download;
- `tijdlijn`: alle stappen in chronologische volgorde.

Voor diepere technische analyse blijven ook de ruwe logs bestaan:

```text
logs/YYYY-MM-DD.jsonl
logs/YYYY-MM-DD-errors.jsonl
```

Iedere browseraanvraag krijgt een `requestId`. Bij een fout toont de interface zowel deze referentie als het bijbehorende diagnosebestand.

Voorbeeld:

```bash
cat logs/requests/latest.json
grep 'req-...' logs/2026-06-18*.jsonl
```

De logs bevatten onder andere:

- start en einde van HTTP-aanvragen;
- bestandsnamen, types en groottes;
- parserstatus en verwerkingstijd per document;
- duplicaatdetectie;
- Anthropic-model, tokengebruik en fallback;
- Excelgeneratie en downloadstatus;
- foutnaam, foutcode en beperkte stacktrace.

Documentinhoud, API-keys en volledige uploadbuffers worden niet gelogd.

## Belangrijke mappen

```text
Input/                  voorbeeldinput
Output/                 officiële Excel-template
Generated/              tijdelijke gegenereerde fiches
Context/                projectcontext en bouwlog
public/                 webinterface
src/                    server, parsers, AI-regels en Excel-generator
test/                   automatische tests
```

## Bekende dependency-opmerking

`npm audit` meldt momenteel een gematigde waarschuwing in een indirecte dependency van ExcelJS. De onopgeloste kwetsbare `xlsx`-package is bewust verwijderd. Excelbestanden worden alleen als data gelezen en XLSM-macro's worden niet uitgevoerd.

# Changelog

## Unreleased

- Opslaglimiet en uitnodigingscode (beveiligingsharding P3-2): elke ruimte heeft een limiet voor quizafbeeldingen — originelen en thumbnails samen, standaard 250 MB, instelbaar met `ROOM_IMAGE_QUOTA_MB`. Uploads, thumbnails en imports boven de limiet krijgen HTTP 413 (`quota_exceeded`) en slaan niets op; de import is alles-of-niets. De ruimte rij wordt vergrendeld (`FOR UPDATE`), zodat parallelle uploads de limiet niet samen kunnen passeren. Niet-gekoppelde afbeeldingen worden na 24 uur in plaats van 30 dagen opgeruimd. Optionele instelling `ROOM_INVITE_CODE` (of `ROOM_INVITE_CODE_FILE`): wanneer gezet, vereist het aanmaken van een ruimte een uitnodigingscode — constante-tijd vergelijking, rate-limit per client, HTTP 403 (`invite_required`) — en toont het startscherm een veld **Uitnodigingscode**. `scripts/preflight.sh` waarschuwt wanneer geen code is ingesteld.
- Hersteld: quizafbeeldingen en het exporteren van quizzen werken weer in de browser. Deze leesroutes weigeren een vreemde `Origin`, maar vereisen de header niet langer, omdat browsers hem bij gewone GET-verzoeken weglaten.
- Hersteld: ongeldige WebSocket-verzoeken worden netjes geweigerd.
- Hersteld: een nieuwe installatie start weer. PostgreSQL staat opnieuw op versie 17, passend bij bestaande `pgdata_v2`-volumes, en de healthcheck wacht tot de database echt klaar is. De Docker-tests vinden hun testbestanden en de hostpoort is instelbaar met `APP_PORT`.
- Quizzen exporteren en importeren als back-up: via Quizzen → Exporteren download je alle quizzen van de ruimte (of één quiz via het downloadicoon op de kaart) als versie-1 JSON-bestand (`scanscore-quiz-export`) met vragen, sjablonen, punten en afbeeldingen (base64). Via Importeren lees je zo'n bestand weer in — handig na een `purge-room` of op een nieuwe server. Bij een dubbele titel krijgt de geïmporteerde quiz ` (kopie)` (of ` (kopie 2)`, …) erachter; de API accepteert ook `onDuplicate: "skip"`. Import valideert strikt (max. 32 MB bestand, 50 quizzen, 100 vragen, 5 MB per afbeelding met mime-sniffing), draait in één transactie en logt alleen tellingen in het auditlog. Server: `GET /api/quizzes/export`, `GET /api/quizzes/:id/export`, `POST /api/quizzes/import` (`lib/httpApi.js`, formaat in `lib/quizTransfer.js`); geen schemawijziging nodig.
- Vraag-sjablonen voor het publieke scherm: elke quizvraag heeft een `layout` (gestapeld, splitscreen, tekst-op-beeld of alleen-tekst), te kiezen in de quizbouwer onder "Sjabloon". Het publieke scherm rendert de vraagstage in het sjabloon van de huidige vraag (`data-layout` op `.question-stage`, stijlen in `public/app.css`); onbekende waarden vallen terug op `stacked` (`scoreLayout()` in `public/scores.js`). Bestaande databases hebben de kolom al via `003-question-layouts.sql`.
- Voorbeeld van het sjabloon in de quizbouwer: met de knop "Voorbeeld" bij elke vraag zie je in een dialoog exact hoe de vraag (tekst, vertaling, afbeelding, punten) op het publieke scherm verschijnt in het gekozen sjabloon — de vraagstage-markup van het publieke scherm wordt hergebruikt (`#questionPreview` in `public/index.html`, stijlen in `public/app.css`). In het voorbeeld kun je de vier sjablonen vergelijken zonder de bewerker te verlaten; de vraag zelf houdt het gekozen sjabloon.
- Vijf kleurenthema's voor de bediening (Poster, Inkt, Stage, Krijt, Neon) plus "Automatisch", te kiezen onder Meer → Kleuren thema. De themadefinities staan als `html[data-theme='…']`-overrides van de primitieve tokens in `public/app.css`; `public/theme.js` laadt synchroon in `<head>`, past de bewaarde keuze (`localStorage`, sleutel `scorescan-theme`) vóór de eerste render toe en werkt de `<meta name="theme-color">` bij. Het publieke scherm houdt de vaste stage-weergave.
- UX-revamp "Quiznight poster": warm papier/inkt ontwerp voor de spelstudio met vermiljoen accent en harde randen; het publieke scherm is een warm donkere stage met amber spotlight en goud voor de koploper.
- Aanmeldscherm met expliciete keuze tussen "Nieuwe ruimte" en "Aanmelden".
- Spelbediening als live console: vraags stepper, sticky "Volgende vraag", live-spel banner op alle pagina's.
- Deelnemers: doorzoekbare roster en "Nieuwe deelnemer" in een dialoog met expliciete camera-overdracht.
- Quizbouwer: split-weergave (lijst + bewerker) op desktop, overlay op mobiel; alle validatiefouten in één overzicht; niet-opgeslagen-wijzigingen indicator.
- Scores: spelkeuze staat direct op de Scores-pagina.
- Meer: gegroepeerde kaarten voor publiek scherm, sessie en wachtwoord.
- Quizafbeeldingen zijn nu optioneel per vraag (schema-upgrade `005-optional-quiz-images.sql` maakt `quiz_questions.image_id` nullable).
- De image bevat nu `scripts/schema-upgrades/`, zodat een `schema-upgrade`-service die de app-image gebruikt bestaande databases kan bijwerken (o.a. kolom `layout`).
- Beveiligingshardening fase 1: strikte statische-bestandscontrole, `__Host-`-sessiecookie in productie, aparte limiet voor afbeeldinglezen, verlopen sessies krijgen geen WebSocket-updates meer, foutafhandeling voor streams en vaste server-time-outs.
- Beveiligingshardening fase 2: loginlimiet per client-en-ruimtecombinatie; veel mislukte pogingen van verschillende clients vertragen de ruimte (max. 8 s) in plaats van ze te blokkeren. Request bodies worden gelezen zonder databaseconnectie vast te houden, met maximaal zes gelijktijdige afbeeldinguploads; twee gelijktijdige scrypt-bewerkingen met queue-logging.
- Beveiligingshardening fase 3: database-rechten van de app-role versmald tot wat de server gebruikt; auditlog is append-only. Back-ups worden versleuteld met een aparte passphrase; bewaartermijn van 90 dagen voor auditgebeurtenissen (`scripts/retention.sh`) en een purge-script per ruimte (`scripts/purge-room.sh`).

- Quizbouwer met vragen, uploadbare afbeeldingen (met thumbnails) en punten per vraag.
- Quizsessies met snapshot van vraag en afbeelding; laatste vraag rondt de quiz af.
- Quizmaster kiest op het bedieningsscherm tussen klassement en **Vraag + beeld**, en kiest de taal van de vraag: eerste taal, tweede taal of beide; elk publiek scherm volgt automatisch.
- Quizzen hebben twee vrij te benoemen talen met een optionele vertaling per vraag.
- Publieke vraagweergave gebruikt het volledige scherm voor vraag en afbeelding; de ruimtenaam staat klein onder de deelnemers- en vraaginfo.
- Publieke vraagweergave met de actieve vraag en afbeelding, automatisch mee met de volgende vraag.
- UX-vernieuwing voor spelbediening, deelnemers, scores en het publieke scherm.
- Podium, relatieve scorebalken en gemarkeerde huidige vraag in het klassement.
- Snelle puntenkeuzes, wachtwoord tonen/verbergen en bevestigingsdialoog.
- Publiek scherm met live-indicator, volledigschermknop en kopieerbare link.
- Verbeterde mobiele indeling, donkere modus en grotere touchdoelen.

## 1.0.0 - 2026-11-15

- Eerste releaseklare repository.
- Server-authoritative scores met PostgreSQL-transacties.
- Gescheiden owner- en runtime-databasegebruikers.
- Docker Compose-secrets en runtime-privilegetest.
- Mobiele QR-workflow en vernieuwd live scorebord.
- GitHub Actions voor tests en GHCR-imagepublicatie.

# Feature test coverage

Geen eindige testsuite kan letterlijk iedere mogelijke invoer, browser, netwerkstoring of aanvaller simuleren. Deze repository gebruikt daarom meerdere testlagen en houdt de functionele dekking expliciet bij in `test/features/` (één JSON-bestand per feature).

## Bij iedere push en pull request

### Statische en contracttests

`npm run test:unit` controleert:

- aanwezigheid van iedere serveractie en de overeenkomstige UI-bediening;
- host- en displayrollen;
- database-entiteiten en append-only score-events;
- idempotency, undo en auditstructuur;
- minimale runtimeprivileges;
- WebSocket- en browsersecurity-instellingen;
- Docker-secretkoppelingen;
- quizopslag, vraagkoppelingen en sessie-snapshots;
- quiz-API voor opslaan en starten met gesimuleerde database;
- quiz-export/import: versieformaat, strikte validatie, import met afbeelding-remapping, dubbele titels en rollback;
- tweetalige vragen, taalkeuzes en automatische schema-upgrades;
- tweetalige quizantwoorden, sessiesnapshots en het onthullen of verbergen van het antwoord op het grote scherm;
- validatie van de premade quiz en het eenmalig toevoegen ervan bij iedere ruimtecreatie en, voor bestaande ruimtes, bij de eerstvolgende hostaanmelding (een defecte premade quiz blokkeert geen van beide);
- afbeeldingsformaten, uploadroute en quiz-API;
- health- en readinessroutes;
- responsive en toegankelijke UI-elementen;
- parametrisatie van SQL;
- generieke foutafhandeling.

### Functionele end-to-endtest

Voer deze extra integratietest lokaal uit met Docker/PostgreSQL:

`npm run test:e2e` start de echte app en database en controleert:

- readiness;
- spelruimte aanmaken;
- dubbele ruimte weigeren;
- host aanmelden;
- fout hostwachtwoord weigeren;
- persoon en ploeg toevoegen;
- ongeldige speler weigeren;
- dubbele QR-koppeling weigeren;
- onbekende QR-code weigeren;
- precies één actief spel per ruimte;
- spelers tijdens een spel toevoegen en na verwijderen QR opnieuw koppelen;
- gelijke, live herverdeelde puntenpot, inclusief breukdelen;
- omgekeerd scannen met cumulatieve uitsluitingen en gelijke aandelen voor alle andere actieve spelers;
- modusvergrendeling, weigeren van gemengde scans en atomaire weigering zonder ontvangers;
- omgekeerde undo, individuele uitsluitingscorrectie en het wissen van de laatste uitsluiting;
- spelerwijzigingen pas bij de volgende omgekeerde scan of correctie verwerken;
- dubbele winnaarscan blokkeren;
- kaart die in beeld blijft niet meetellen voor de volgende vraag;
- gedeelde plaatsen bij gelijke punten en geen koploper zonder punten;
- winnaar uit huidige of eerdere vraag verwijderen;
- eerdere vraag corrigeren en volgende vraag hervatten;
- verouderde vraag-scan weigeren;
- spel stoppen en nieuw spel met nulscores starten;
- historie en scores van verwijderde spelers behouden;
- totalen of punten per vraag tonen;
- quiz aanmaken, bewerken en verwijderen;
- quizafbeelding uploaden, valideren, verkleinen en serveren;
- quizsessie starten met eigen punten per vraag;
- quizantwoorden die pas na onthulling door de quizmaster bij het display aankomen;
- een nieuwe ronde die met haar thema opent, en het podium op het grote scherm;
- laatste vraag afronden en `quiz_finished` weigeren;
- een groot scherm koppelen via zijn QR-code, en die aanvraag intrekken met overal afmelden;
- display aanmelden, de actieve vraag ontvangen en geen quizlijst ontvangen;
- schermkeuze van de quizmaster via de ruimte naar een groot scherm sturen;
- displaymutatie weigeren.

### Databaseprivilegetest

Voer ook deze test lokaal uit met Docker/PostgreSQL:

`npm run test:privileges` controleert met de echte runtimegebruiker dat normale DML werkt en dat onder meer `CREATE`, `ALTER`, `DROP`, `TRUNCATE` en beheerdersrollen niet beschikbaar zijn.

## Lokaal uitvoeren

```bash
npm ci
npm run test:all
```

De Docker-tests vereisen eerst gegenereerde secrets en een geldige `.env`:

```bash
./scripts/generate-secrets.sh
# Pas ALLOWED_ORIGINS aan
./scripts/preflight.sh
docker compose up -d --build
npm run test:all
```

## Grenzen van automatisering

De suite automatiseert alle huidige serveracties en primaire productflows, inclusief quizaanmaak, afbeeldingsupload en een volledige quizsessie. Hardware- en infrastructuurgedrag zoals echte cameratoestemming, verschillende mobiele browsers, TLS-certificaatvernieuwing, reverse-proxyfouten, off-host back-upherstel en onafhankelijke penetratietests blijven aparte acceptatiecontroles.

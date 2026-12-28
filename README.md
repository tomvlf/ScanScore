# ScoreScan

**Scan fysieke QR-kaarten, ken automatisch punten toe en toon de stand live op een tweede scherm.**

ScoreScan is een selfhosted webapp voor quizzen, spellen en activiteiten waarbij spelers een persoonlijke QR-code gebruiken. De quizmaster scant de winnaars van iedere vraag, of kiest omgekeerd scannen zodat alle andere spelers punten krijgen; de server verdeelt de puntenpot gelijk en werkt het grote scherm onmiddellijk bij.

## Wat kun je ermee?

- quizzen maken met eigen vragen, antwoorden, afbeeldingen en punten per vraag;
- elke ruimte, nieuw of bestaand, krijgt de premade quiz **Trivia Time** (72 vragen in negen rondes, met afbeeldingen en antwoorden);
- dezelfde quiz hergebruiken voor meerdere spelsessies;
- spelers of ploegen aan een fysieke QR-kaart koppelen;
- winnaars scannen met de camera van een smartphone;
- omgekeerd scannen, waarbij alle andere actieve spelers of ploegen punten krijgen;
- één sessie tegelijk in een ruimte spelen;
- spelers en hun QR-koppelingen tussen spellen behouden;
- de puntenpot per vraag gelijk verdelen over alle gescande winnaars;
- de vraag met afbeelding tonen op het bedieningsscherm en het grote scherm;
- eerdere vragen tijdens het spel corrigeren;
- totalen of punten per vraag bekijken;
- gestopte spellen als historiek bewaren;
- de stand live tonen op een laptop, tv of beamer;
- alles op je eigen server hosten.

## Hoe werkt een spel?

1. De quizmaster maakt een beveiligde ruimte, een quiz met vragen en afbeeldingen, en koppelt de spelers aan hun QR-kaarten.
2. Bij de start kiest de quizmaster de quiz. De punten per vraag komen uit de quiz; bij een snel spel zonder quiz stelt hij één puntenpot in.
3. Iedere vraag toont de tekst en afbeelding op het bedieningsscherm. Kies **Normaal** om winnaars te scannen of **Omgekeerd** om alle andere actieve spelers punten te geven. De pot wordt live gelijk verdeeld.
4. Eén rode knop leidt de ronde: **Toon antwoord**, **Toon stand**, **Volgende vraag**. Na de laatste vraag rondt de quizmaster de quiz af.
5. Eerdere vragen zijn tijdens het spel opnieuw te openen om winnaars te corrigeren.
6. Het grote scherm volgt de rode knop vanzelf, ook op een ander toestel. Het toont de vraag, het antwoord of de stand.

## Opbouw

ScoreScan gebruikt twee productieservices:

- **app**: de webinterface en server-authoritative spellogica;
- **db**: PostgreSQL voor spelruimtes, spelers, score-events en auditgegevens;
- **privilege-test**: controleert dat de runtimegebruiker geen schemawijzigingen kan uitvoeren.

De applicatie gebruikt een afzonderlijke, beperkt bevoegde databasegebruiker. PostgreSQL is alleen bereikbaar via het interne Docker-netwerk.

## Vereisten

Voor een productie-installatie heb je nodig:

- een Linuxserver met Docker Engine;
- Docker Compose v2.24.4 of nieuwer;
- `openssl`;
- Python 3;
- een domeinnaam;
- een HTTPS-reverse-proxy met WebSocketondersteuning.

De app wordt lokaal aangeboden op `127.0.0.1:8088`. PostgreSQL publiceert geen poort naar de Docker-host.

De hostpoort is instelbaar met `APP_PORT` in `.env` (standaard `8088`). Draai je
meerdere stacks naast elkaar, geef dan elke stack een eigen `COMPOSE_PROJECT_NAME`
en `APP_PORT` in de `.env` van die stack.

---

# Snelle installatie

## 1. Repository ophalen

```bash
git clone https://github.com/tomvlf/ScanScore.git
cd ScanScore
```

## 2. Secrets genereren

```bash
./scripts/generate-secrets.sh
```

Dit maakt lokaal aan:

- `.env` met alle benodigde omgevingsvariabelen;
- een database-ownerwachtwoord en een afzonderlijk runtimewachtwoord;
- databaseverbindingen voor beide rollen;
- een server-pepper en QR-encryptiesleutel.

Het bestand `.env` bevat geheimen, wordt door Git genegeerd en krijgt permissies `0600`. **Commit dit bestand nooit.**

## 3. Publiek domein instellen

Open `.env` en vervang de voorbeeldwaarde:

```text
ALLOWED_ORIGINS=https://quiz.example.be
```

Gebruik je exacte publieke adres, bijvoorbeeld:

```text
ALLOWED_ORIGINS=https://quiz.jouwdomein.be
```

Gebruik:

- `https://`;
- geen wildcard;
- geen pad achter het domein;
- geen slash op het einde.

## 4. Configuratie vooraf controleren

```bash
./scripts/preflight.sh
```

De preflight controleert onder meer:

- Docker en Docker Compose;
- de aanwezigheid en lengte van alle secrets;
- de HTTPS-origin;
- de geldigheid van `compose.yml`;
- dat de app geen database-ownercredential ontvangt;
- dat PostgreSQL geen poort publiceert;
- dat het backendnetwerk intern is;
- een waarschuwing (geen fout) als `ROOM_INVITE_CODE` niet is ingesteld, zodat
  ruimten niet openstaan voor iedereen.

Los eventuele foutmelding eerst op voordat je verdergaat.

## 5. Stack starten

Gebruik de automatisch gebouwde Docker-image zonder lokaal te bouwen:

```bash
export COMPOSE_FILE=compose.yml:compose.ghcr.example.yml
./scripts/preflight.sh
docker compose pull
docker compose up -d --no-build
```

De image `ghcr.io/tomvlf/scanscore:latest` wordt na een push naar `main`
gepubliceerd voor `linux/amd64` en `linux/arm64` als de CI- en
containerveiligheidscontroles voor dezelfde revisie slagen, net als bij Athlima.
De eerste build moet voltooid zijn voordat je de image kunt ophalen.
Elke containerworkflow-run krijgt ook een oplopend versienummer `1.0.<runnummer>`
en een vaste tag `sha-<volledige-commit-SHA>`. Stel `SCANSCORE_IMAGE_TAG` in
`.env` in op dat versienummer als Dockhand een versie-tag volgt; de standaard is `latest`.
Een release-tag vervangt `latest` niet.

Maak het containerpakket na de eerste publicatie publiek via de pakketinstellingen
op GitHub als installeren zonder login gewenst is. Voor een privaat pakket moet
je eerst bij `ghcr.io` inloggen met een token met `read:packages`-toegang.

Wil je in plaats daarvan lokaal bouwen, laat `COMPOSE_FILE` dan weg:

```bash
docker compose up -d --build
```

Voer bij een nieuwe shell opnieuw `export COMPOSE_FILE=compose.yml:compose.ghcr.example.yml`
uit als je de gepubliceerde images gebruikt. Zo gebruikt ook de testservice
dezelfde image zonder lokale build.

Bekijk daarna de toestand:

```bash
docker compose ps
```

Verwacht resultaat:

- `db` wordt **healthy**;
- `app` wordt **healthy**.

Logs bekijken:

```bash
docker compose logs -f app db
```

## 6. Databasebeperkingen testen

```bash
./scripts/test-runtime-privileges.sh
```

Deze integratietest bevestigt dat de applicatie normale spelgegevens kan lezen en schrijven, maar geen tabellen kan aanmaken, wijzigen, verwijderen of leegmaken.

## 7. Reverse proxy instellen

Laat je reverse proxy HTTPS en WebSocketverbindingen doorsturen naar:

```text
http://127.0.0.1:8088
```

Dit is de standaardhostpoort; gebruik de waarde van `APP_PORT` in `.env` als je die hebt gewijzigd.

Sta voor quizafbeeldingen een request body van minstens 6 MB toe
(bijvoorbeeld `client_max_body_size 6m` in nginx). De applicatie weigert
afbeeldingen groter dan 5 MB en accepteert alleen JPG, PNG en WebP.

Gebruik precies zoveel `TRUST_PROXY_HOPS` als er vertrouwde proxy's tussen de
publieke client en de app staan (standaard `1`). De proxy moet de ontvangen
`X-Forwarded-For`-keten bijwerken met het echte clientadres en dat adres niet in
een willekeurig clientheader laten vervangen. Bij een rechtstreeks verbinding
zonder proxy zet je de waarde op `0`.

Publiceer de app-poort (standaard `8088`, zie `APP_PORT`) niet rechtstreeks op internet. Gebruik de toepassing in productie uitsluitend via HTTPS/WSS, anders is de camerafunctie op veel mobiele browsers niet beschikbaar.

## 8. Eerste functionele test

Open je publieke ScoreScan-adres en doorloop deze controle:

1. Maak een tijdelijke spelruimte.
2. Bewaar de gekozen ruimtenaam en het wachtwoord.
3. Controleer dat je automatisch als quizmaster bent aangemeld.
4. Registreer drie testspelers en start een spel met een puntenpot van 50.
5. Scan twee winnaars en controleer dat zij elk 25 punten krijgen.
6. Scan een derde winnaar en controleer dat de punten herverdelen naar circa 16,67 per speler.
7. Open vraag 1 opnieuw, verwijder een winnaar en controleer de herverdeling.
8. Open `/scoreboard.html` op een ander toestel, kies op je telefoon **Verbinden > Scan de code op het scherm** en bevestig. Ga daarna met de rode knop van **Toon antwoord** naar **Toon stand** en **Volgende vraag**.
9. Stop het spel en start een nieuw spel; de spelers blijven, de nieuwe scores beginnen op nul.

---

# ScoreScan gebruiken

## Een quiz maken

1. Open **Quizzen** en kies **Nieuwe quiz**.
2. Geef de quiz een titel en naam voor beide talen, bijvoorbeeld **Nederlands** en **English**.
3. Voeg per vraag een tekst in de eerste taal, een puntenwaarde en optioneel een vertaling in de tweede taal, een antwoord in beide talen en een afbeelding toe.
4. Afbeeldingen mogen JPG, PNG of WebP zijn en maximaal 5 MB groot. De afbeelding wordt in de database bewaard en meegestuurd in back-ups. Elke ruimte heeft een opslaglimiet voor afbeeldingen: originelen en thumbnails samen maximaal 250 MB standaard (instelbaar met `ROOM_IMAGE_QUOTA_MB` in `.env`). Is die limiet bereikt, dan worden uploads, thumbnails en imports geweigerd zonder iets op te slaan.
5. Voeg vragen toe, verplaats ze met de pijlen of verwijder ze. Kies **Quiz opslaan**.
   - **Tijd:** elke vraag krijgt 1 minuut. Kies per vraag een andere tijd of **Geen timer**; een nieuwe vraag neemt de tijd van de vorige over.
   - **Rondes (optioneel):** met **Ronde toevoegen** begin je een nieuwe ronde met een eigen thema, bijvoorbeeld *Film en televisie*, en als je wilt een afbeelding. In een bestaande quiz kies je **Ronde hier** bij de vraag waarmee de ronde begint. Een ronde loopt tot de volgende begint; verplaats je vragen, dan blijft het begin van de ronde op zijn plaats.
6. Een quiz blijft bewerkbaar en is opnieuw te spelen. Een gestarte sessie houdt een snapshot van de vraagteksten, antwoorden, afbeelding en punten, zodat spelhistoriek nooit verandert.

Het antwoord is alleen op het bedieningsscherm zichtbaar. Met **Toon antwoord** toont de quizmaster het op het grote scherm; **Menu > Antwoord verbergen** haalt het weer weg. Bij een meerkeuzevraag licht de juiste keuze op. Zet de keuzes daarvoor onderaan de vraagtekst, elk op een eigen regel met `1.`, `2.`, … of `a)`, `b)`, …, en vul als antwoord de tekst van de juiste keuze in.

Start een sessie met **Start** op de quizkaart, of kies de quiz op **Spelen**. De spelers, QR-kaarten en het scoreverloop werken zoals bij een snel spel.

Elke nieuwe ruimte start automatisch met de premade quiz **Trivia Time**: 71 meerkeuzevragen met een afbeelding in acht rondes (Dieren, Logo's, Showbizz, Trivia, Sport, Biologie, Kunst en Afkortingen) en een finale met een doe-opdracht, elk 10 punten. De juiste antwoorden zijn alleen op het bedieningsscherm zichtbaar en kunnen met **Toon antwoord** op het grote scherm worden onthuld. De quiz is net als elke andere quiz bewerkbaar, exporteerbaar en verwijderbaar. Bestaande ruimtes krijgen de quiz één keer, bij de eerstvolgende aanmelding van de quizmaster; verwijder je hem, dan komt hij niet terug. Had een ruimte de quiz al voor de rondes erbij kwamen, dan blijft haar exemplaar zoals het is; voeg de rondes daar toe met **Ronde hier**. De meegeleverde afbeeldingen tellen niet mee voor de opslaglimiet.

## Installeren als Android-app

Open het publieke **HTTPS-adres** in Chrome op Android. Kies in het Chrome-menu
**Toevoegen aan startscherm → Installeren** (of **App installeren**, afhankelijk
van de Chrome-versie). ScoreScan opent daarna als zelfstandige app zonder
browseradresbalk en krijgt een eigen app-icoon.

Verwijder een eerder gemaakte snelkoppeling en vernieuw de website als Chrome
nog de oude versie toont. Installatie als Android-WebAPK vereist Chrome met
Google Mobile Services; zonder die ondersteuning kan Chrome alleen een
snelkoppeling aanbieden. Een lokaal HTTP-IP-adres is niet installeerbaar.

De geïnstalleerde app blijft een internetverbinding nodig hebben voor aanmelden,
QR-koppelingen en live scores. Er worden geen offline scores of oude
appbestanden gecachet; nieuwe versies worden bij het openen opgehaald.

## Een spelruimte maken

Klik op het startscherm op **Nieuwe ruimte maken** en vul een unieke ruimtenaam
van maximaal 80 tekens in, bijvoorbeeld `Familiequiz`. De app stelt een wachtwoord
voor, zoals `sneeuw-lamp-koffie-tak-42`. Schrijf het op, vraag een ander voorstel
of kies zelf een wachtwoord van minstens 16 tekens.

Klik op **Ruimte maken**. Je wordt automatisch aangemeld met de gekozen
ruimtenaam en het wachtwoord. Je blijft op dit apparaat maximaal 24 uur aangemeld,
ook na vernieuwen of het heropenen van de browser. Daarna meld je je opnieuw aan
met hetzelfde wachtwoord; de laatst gebruikte ruimtenaam staat al ingevuld. Hoofdletters in de
ruimtenaam maken geen verschil; spaties aan het begin en einde worden genegeerd.

Bestaat de ruimtenaam al? Kies een andere naam voor een nieuwe ruimte, of meld
je aan met het wachtwoord van die ruimte.

Vraagt de server een uitnodigingscode (instelling `ROOM_INVITE_CODE` in `.env`),
dan verschijnt er bij **Nieuwe ruimte maken** een veld **Uitnodigingscode**. Vul die in;
zonder geldige code kan geen nieuwe ruimte worden gemaakt. Staat de instelling
leeg (standaard), dan kan iedereen een ruimte maken.

De aanmelding gebruikt een intrekbare `Secure`, `HttpOnly`-cookie. Het wachtwoord
wordt alleen via HTTPS naar de loginroute verstuurd en niet in browseropslag
of over de WebSocket verstuurd. Na de HTTPS-login ontvangt de browser een
rollen- en sessiegebonden ticket van 30 seconden dat exact één keer gebruikt kan
worden om de WebSocket te openen. Loginpogingen worden per client-en-ruimte-
combinatie databasegewijs begrensd, zodat herstarten of meerdere app-instanties
de limiet niet resetten. Veel mislukte pogingen van verschillende clients samen
vertragen de ruimte tijdelijk (oplopend tot 8 seconden) in plaats van ze te
blokkeren, zodat een echte quizmaster ook tijdens een aanval kan blijven
aanmelden. **Afmelden** trekt deze browsersessie en haar open tickets in. Een groot
scherm in dezelfde browser blijft gekoppeld tot je daar op **Ontkoppelen** klikt.
Gebruik dit op gedeelde apparaten; privévensters en het wissen van cookies kunnen
de aanmelding eerder verwijderen.

Tik op de naam van de ruimte en kies **Instellingen** om het gedeelde wachtwoord te
wijzigen of alle toestellen af te melden. Beide acties vereisen een geldige host-sessie. Een wachtwoordwijziging
trekt alle bestaande host- en displaysessies en open koppelcodes onmiddellijk in, ook een gescande QR-code die nog niet gekoppeld is.

## Spelers registreren en beheren

1. Open **Spelers** en kies **Speler toevoegen**, of kies **Toevoegen** op het startscherm.
2. Vul de naam in en kies **Persoon** of **Ploeg**.
3. Kies **QR-kaart koppelen** en scan de persoonlijke QR-code.

Bij het wisselen van scherm stopt de actieve scanner, zodat de puntenscanner
en de spelersscanner de camera niet tegelijk vasthouden. Start de gewenste
scanner opnieuw op het nieuwe scherm. Cameraproblemen blijven bij de
spelersscanner zichtbaar; controleer bij een blokkering de cameratoestemming
in de site-instellingen van je browser en gebruik het HTTPS-adres van de app.
Een speler kan vóór, tijdens of na een spel worden toegevoegd. Verwijderen
haalt de speler uit de ruimte; reeds behaalde scores blijven in de
spelhistoriek staan. Een vrijgekomen QR-code kan opnieuw worden gekoppeld.

## Spelen en punten verdelen

Tijdens een spel staat alles op één scherm: de vraag met het juiste antwoord, de
camera, de winnaars en één rode knop. Toont het grote scherm het rondethema, de stand of
het podium, dan zie je dat ook hier, op de plaats van de vraag. De knop leidt de ronde en het grote scherm
volgt: **Toon antwoord**, **Toon stand**, **Volgende vraag**. Met **Stand overslaan**
ga je meteen verder. Op een laptop werkt ook de spatiebalk. Scannen kan in elke stap
en de camera blijft aan bij de volgende vraag.

Heeft de quiz rondes, dan leidt de rode knop ook langs de tussenschermen:

1. het thema van de ronde;
2. per vraag: vraag, antwoord, stand;
3. na de stand van de laatste vraag: het podium met de top 3;
4. het thema van de volgende ronde.

De stand en het podium kun je overslaan. Bij gelijke punten delen spelers een trede;
zolang niemand punten heeft, is er geen podium. De laatste ronde eindigt met het podium
van de eindstand.

Al het andere zit achter **Menu**: winnaars verwijderen, de taal van het publieke
scherm, een andere vraag, de andere pagina's en het spel stoppen. Een snel spel zonder
quiz toont altijd de stand en heeft alleen **Volgende vraag**.

1. Open **Spelen**. De eerste quiz staat al gekozen; kies een andere, of **Snel spel zonder quiz** met één puntenpot. Kies **Quiz starten** of **Spel starten**.
2. De actieve vraag met afbeelding en tekst staat boven de scanner. Scan iedere
   winnaar van de huidige vraag. Iedere geldige scan krijgt aanvankelijk de
   volledige pot; de app herberekent de gelijke aandelen onmiddellijk zodra er
   meer winnaars bijkomen.
3. Voorbeeld: bij 50 punten krijgen twee winnaars 25 punten elk. Bij drie
   winnaars is dat 16,67 per winnaar. Breukdelen blijven intern behouden; de
   weergave rondt af op twee decimalen.
4. Volg de rode knop tot **Volgende vraag**. Bij de laatste vraag wordt dat
   **Quiz afronden**.
5. Kies een eerdere vraag onder **Menu > Ga naar vraag** om een winnaar te verwijderen of
   opnieuw te scannen. De verdeling en totaalscores worden direct bijgewerkt.
6. Rond de quiz af wanneer het afgelopen is. Een nieuwe sessie begint met nul
   punten; spelers, QR-koppelingen en eerdere spelresultaten blijven bewaard.

## Groot scherm openen

Kies op het startscherm **Verbinden** en dan **Groot scherm openen**. Later vind je dat
venster ook in het menu achter de ruimtenaam. Het scherm koppelt zichzelf en je blijft aangemeld; sleep het venster naar
de aangesloten tv of beamer.

Open op een ander toestel dit adres, of klik op het aanmeldscherm op **Dit toestel is
het grote scherm**:

```text
https://quiz.jouwdomein.be/scoreboard.html
```

Dat scherm toont een QR-code. Tik op je telefoon op **Verbinden** en dan op **Scan de code
op het scherm**, richt de camera op de tv en bevestig met **Koppelen**. Controleer daarbij of
de code in de vraag dezelfde is als op het scherm. Het scherm is na enkele seconden
verbonden. De QR-code vernieuwt zichzelf. Je kunt hem ook scannen met de camera op
**Spelen**, of met de gewone camera-app van een telefoon waarop je als quizmaster bent aangemeld.

Heb je geen camera? Kies dan in hetzelfde venster **Geen camera? Gebruik een koppelcode >
Toon koppelcode**. Open op het andere toestel **Liever een code typen?** en vul de 8 tekens
in. Die code is 10 minuten geldig en werkt één keer.

De scoreboardsessie is aan de `display`-rol gebonden en kan niet zonder een
nieuwe aanmelding naar een host-sessie worden omgezet. Ook dit scherm blijft na
vernieuwen of heropenen aangemeld. Het grote scherm kan
geen spelers of scores wijzigen.

Het grote scherm toont altijd één ding: de naam van de ruimte (vóór een
spel), het thema van een ronde, de vraag, het podium of de punten. De rode knop op **Spelen** wisselt daartussen; zelf
kiezen kan onder **Menu**. Daar kiest de quizmaster ook welke taal het grote scherm
toont: de eerste taal, de tweede taal of beide. Het grote scherm volgt die
keuzes direct, ook op een ander toestel. In de vraagweergave vullen de afbeelding,
de vraag en de keuzes het volledige scherm; alleen het vraagnummer staat klein in
de hoek. Heeft de vraag een tijd, dan telt een klok af vanaf het moment dat ze in beeld
komt, ook op **Spelen**. Op 0:00 gebeurt er niets vanzelf: de quizmaster toont het
antwoord. De puntenweergave toont plaats, naam en punten, en wat de huidige vraag
opleverde. Vanaf 11 spelers staan er twee kolommen, vanaf 21 spelers wisselen
pagina's elkaar elke 10 seconden af. Een snel spel zonder vragen en een afgerond
spel tonen altijd de punten. De vraag wisselt automatisch mee met de volgende
vraag.

De knoppen **Volledig scherm** en **Ontkoppelen** verschijnen als je de muis
beweegt, het scherm aanraakt of een toets indrukt. Eerdere spellen en punten per
vraag bekijk je in de spelbediening onder **Scores**. Ontbreekt een vertaling voor een vraag, dan valt het scherm terug op de
eerste taal.

Het gedeelde wachtwoord geeft ook toegang tot de spelbediening: deel het alleen
met vertrouwde personen. Wachtwoorden worden niet langer rechtstreeks op de
WebSocket geaccepteerd.

---

# Beheer

## Stoppen en opnieuw starten

```bash
docker compose stop
docker compose start
```

## Bijwerken vanuit Git

Maak eerst een back-up. Haal daarna de nieuwe configuratie en gepubliceerde image op:

```bash
git pull --ff-only
export COMPOSE_FILE=compose.yml:compose.ghcr.example.yml
./scripts/preflight.sh
docker compose pull
docker compose up -d --no-build
```

Gebruik je een vaste `SCANSCORE_IMAGE_TAG`, werk die dan eerst bij in `.env`.
Voor een lokale build gebruik je in plaats daarvan:

```bash
git pull --ff-only
docker compose up -d --build
```

Controleer vervolgens:

```bash
docker compose ps
./scripts/test-runtime-privileges.sh
```

De `schema-upgrade`-service past bij iedere `docker compose up` de idempotente
scripts uit `scripts/schema-upgrades/` toe met de database-ownerrol. Zo krijgen
bestaande databases automatisch nieuwe kolommen; de app start pas nadat de
upgrade geslaagd is. Een volledig nieuwe installatie krijgt hetzelfde schema
via `postgres-init/003-schema.sql`.

## Back-up maken

```bash
./scripts/backup.sh
```

Het script maakt een PostgreSQL-dump, versleutelt die met AES-256 (openssl,
PBKDF2, 600.000 iteraties) en bewaart een SHA-256-controlebestand in `backups/`
(mapmodus `700`, bestanden `600`). Quizafbeeldingen zitten in de database en
worden dus mee in de dump bewaard. Versleuteling gebruikt `BACKUP_PASSPHRASE`
uit `.env`; bewaar die passphrase apart van de back-ups, anders is herstel
onmogelijk.

Herstel een back-up:

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_PASSPHRASE \
  -in backups/scanscore-<stempel>.dump.enc -out /tmp/restore.dump
docker compose exec -T db sh -ec 'PGPASSWORD="$POSTGRES_PASSWORD" exec pg_restore -U scanscore_owner -d scanscore --clean --if-exists --no-owner --no-acl' < /tmp/restore.dump
```

Voor productiegebruik:

- kopieer back-ups naar een andere machine of opslagdienst;
- controleer of geplande back-ups werkelijk slagen;
- test maandelijks een herstel in een afzonderlijke database;
- bewaar de server-pepper, QR-encryptiesleutel en back-uppassphrase eveneens buiten de server.

## Bewaartermijnen en privacy

- Auditgebeurtenissen worden bewaard gedurende 90 dagen. Plan dagelijks
  `./scripts/retention.sh` via cron op de host; de app-databaserol kan
  auditrijen alleen toevoegen, nooit wissen of wijzigen.
- Een volledige ruimte met alle spelers, spellen, quizzen en afbeeldingen
  verwijder je met `./scripts/purge-room.sh '<ruimtenaam>'`. Auditrijen blijven
  geanonimiseerd (zonder ruimteverwijzing) bewaard tot de bewaartermijn
  verstrijkt.

## Status en logs

```bash
docker compose ps
docker compose logs --tail=100 app
docker compose logs --tail=100 db
```

De readinesscontrole is beschikbaar via de appcontainer op `/readyz`.

---

# Problemen oplossen

## De camera opent niet

Controleer dat:

- de website via HTTPS wordt geopend;
- de browser cameratoegang heeft gekregen;
- geen andere app de camera gebruikt;
- je de pagina opnieuw hebt geladen na het geven van toestemming.

## De app blijft offline

Controleer:

```bash
docker compose ps
docker compose logs --tail=100 app
docker compose logs --tail=100 db
```

Controleer ook of de reverse proxy WebSocket-upgrades doorstuurt en of `ALLOWED_ORIGINS` exact overeenkomt met het publieke adres.

Valt de verbinding tijdens een spel weg, dan verbinden het bedieningsscherm en
het grote scherm automatisch opnieuw. De server houdt stille verbindingen elke 25
seconden actief; stel de time-out van de reverse proxy voor WebSockets daarom op
minstens 60 seconden in (bijvoorbeeld `proxy_read_timeout 60s` in nginx). De
melding `db_connection_lost` of `http_error` in het applog wijst op een
databaseverbinding die wegviel of te traag was.

## `preflight.sh` weigert de origin

Gebruik één exact HTTPS-adres zonder wildcard of slash op het einde:

```text
ALLOWED_ORIGINS=https://quiz.jouwdomein.be
```

## De database initialiseert niet

Bekijk de databaselogs:

```bash
docker compose logs db
```

De app gebruikt alleen een lege releasevolume. Verwijder of vervang de
releasevolume als opnieuw initialiseren gewenst is; oude appdata wordt dan
verwijderd.

## De privilegetest mislukt

Voer uit:

```bash
docker compose logs db
docker compose --profile test run --rm privilege-test
```

Een mislukte test betekent dat de database niet met de verwachte runtimebeperkingen draait. Gebruik de installatie dan nog niet publiek.

---

# Ontwikkeling

Dependencies installeren en controles uitvoeren:

```bash
npm ci
npm run check
npm run test:unit

# Met een draaiende Docker-stack:
npm run test:e2e
npm run test:privileges
```

Volledige repositorycontrole:

```bash
npm run repo:check
```

Belangrijke mappen (AI-agents: zie eerst [AGENTS.md](AGENTS.md)):

```text
server.js        startpunt: bouwt de app via lib/ en listent
lib/             serverlogica (core, http, ws, features, app)
public/          browserinterface en quizbouwer
postgres-init/   volledig schema voor een nieuwe release-database
scripts/         installatie-, test- en beheerhulpmiddelen (incl. schema-upgrades/)
test/            unit tests + integratietests en test/features/ (featurematrix)
docs/            handleidingen en beslissingsrecords (index: docs/README.md)
.github/         CI, containerrelease en Dependabot
```

Elke push naar `main` publiceert `ghcr.io/tomvlf/scanscore:latest` en een
`sha-<volledige-commit-SHA>`-tag plus een oplopende versie-tag `1.0.<runnummer>`
via GitHub Actions. Een release-tag zoals `v1.0.0` publiceert daarnaast de
semantische versietags `1.0.0` en `1.0` in GitHub Container Registry.

---

# Beveiliging en documentatie

- [Documentatie-index](docs/README.md)
- [Automatische featuretests](docs/feature-test-coverage.md)
- [Securitybeleid](SECURITY.md)
- [Docker-secretscontrole](docs/docker-secrets-review.md)
- [Volledige frisse-installatiechecklist](docs/fresh-install-checklist.md)
- [Repository-inventaris](docs/repository-inventory.md)
- [UX-ontwerpnotities](docs/ux-design-notes.md)
- [Bijdragen](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

Meld beveiligingsproblemen privé. Plaats nooit wachtwoorden, WebSocket-tickets, QR-codes, databasedumps of persoonsgegevens in een openbaar issue.

## Licentie

ScoreScan wordt gepubliceerd onder de [MIT-licentie](LICENSE).

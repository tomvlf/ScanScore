# ScoreScan Production

## Installatie
1. Voer `./scripts/generate-secrets.sh` uit. De benodigde omgevingsvariabelen met geheimen komen in `.env` (permissies `0600`).
2. Vervang `ALLOWED_ORIGINS` in `.env` door het exacte HTTPS-domein.
3. Start met `docker compose up -d --build`.
4. Publiceer uitsluitend `127.0.0.1:8088` via een HTTPS-reverse-proxy met WebSocket-upgrade.
5. Open `/healthz` en controleer de container-healthchecks.

## PostgreSQL-initialisatie
Elke release initialiseert een nieuwe `pgdata_v2`-volume met één volledig
eindtoestandsschema uit `postgres-init/`. Er is geen migratieservice en
bestaande volumendata wordt niet hergebruikt. `SELECT ... FOR UPDATE`
serialiseert wijzigingen binnen één quizruimte. Een UUID-idempotency key
voorkomt dat dezelfde scanrequest tweemaal wordt verwerkt.

## Quizzen en afbeeldingen
Een ruimte kan meerdere quizzes bevatten. Elke quiz heeft een naam voor twee
talen, bijvoorbeeld Nederlands en English. Elke vraag heeft een verplichte tekst
in de eerste taal, een puntenwaarde en optioneel een vertaling, een antwoord in
beide talen en een afbeelding (JPG, PNG of WebP, maximaal 5 MB).
Afbeeldingen worden als onveranderlijke assets in PostgreSQL bewaard en zitten
dus automatisch in de databaseback-up. De reverse proxy moet request bodies van
minimaal 6 MB doorlaten.

Via **Exporteren** op de Quizzen-pagina download je alle quizzen van de ruimte
als JSON-back-upbestand (vragen, antwoorden, sjablonen, punten en afbeeldingen). Met het
downloadicoon op een quizkaart exporteer je één quiz. Via **Importeren** lees je
zo'n bestand weer in, bijvoorbeeld na het opschonen van een ruimte of op een
nieuwe server. Bestaande quizzen blijven daarbij ongewijzigd; een titel die al
bestaat krijgt ` (kopie)` erachter. Een back-upbestand is maximaal 32 MB.

Bij het starten van een sessie worden de quizvraag, het antwoord, de afbeelding en punten in het
spel gekopieerd. Later bewerken of verwijderen van de quiz verandert lopende of
afgesloten sessies niet. Een quiz blijft herbruikbaar voor nieuwe sessies. De
rode knop op het speelscherm leidt de ronde: **Toon antwoord**, **Toon stand**,
**Volgende vraag**. Bij een quiz met rondes komt daar vóór de eerste vraag het thema bij
en na de stand van de laatste vraag het podium. Onder **Menu** kiest de quizmaster zelf wat het grote scherm
toont en in welke taal: eerste taal, tweede taal of beide.
Elke vraag heeft een tijd (standaard 1 minuut, per vraag aan te passen of uit te zetten); de klok
loopt vanaf het moment dat de vraag op het grote scherm staat en is ook op het speelscherm te zien.
Het speelscherm toont het rondethema, de stand en het podium mee, op de plaats van de vraag.
Het grote scherm volgt die keuzes via de ruimte, ook op een ander toestel, en
wisselt automatisch mee naar de volgende vraag. De vraagweergave vult het
scherm; alleen het vraagnummer staat klein in de hoek. De puntenweergave toont
enkel plaats, naam en punten. Eerdere spellen bekijk je onder **Scores**. Ontbreekt
een tweede taal voor een vraag, dan wordt de eerste taal getoond.

Het antwoord van een vraag is alleen op het bedieningsscherm zichtbaar, bij de
actieve vraag. Met **Toon antwoord** toont de quizmaster het op het
grote scherm; **Menu > Antwoord verbergen** haalt het weer weg. Toont het scherm
op dat moment de stand, dan schakelt het over naar de vraag. Staan de
keuzes onderaan de vraagtekst op eigen regels (`1.`, `2.`, … of `a)`, `b)`, …) en
is het antwoord gelijk aan één keuze, dan licht die keuze op.
Het antwoord volgt de taalkeuze van het scherm, net als de vraag zelf.

Elke nieuwe ruimte start automatisch met de premade quiz **Trivia Time**: 71
meerkeuzevragen met afbeeldingen in acht rondes (Dieren, Logo's, Showbizz,
Trivia, Sport, Biologie, Kunst en Afkortingen) en een finale met een
doe-opdracht, elk 10 punten. De antwoorden
zijn net als bij zelf gemaakte quizzen alleen op het bedieningsscherm zichtbaar
tot je ze onthult. De quiz is bewerkbaar, exporteerbaar en verwijderbaar zoals
elke andere quiz. Ruimtes die al bestonden, krijgen de quiz één keer bij de
eerstvolgende aanmelding van de quizmaster; na verwijderen komt hij niet terug.
De meegeleverde afbeeldingen tellen niet mee voor de opslaglimiet van de ruimte.

## Startscherm en menu
Na het aanmelden toont **Spelen** drie regels: de spelers, de quiz en het grote
scherm. Een groen icoon betekent dat die regel klaar is. De eerste quiz van de
lijst staat al gekozen; kies **Snel spel zonder quiz** om zelf vragen te stellen.
Alleen de quiz of de punten per vraag zijn nodig om te starten: spelers toevoegen en een groot
scherm verbinden kan ook later.

Er zijn drie tabbladen: **Spelen**, **Spelers** en **Quizzen**. Tik op de naam van de
ruimte voor **Scores** (ook van vorige spellen), **Groot scherm**, **Instellingen**
(kleuren, wachtwoord, overal afmelden) en **Afmelden**. Tijdens een spel staat dat
allemaal, behalve afmelden, onder **Menu**. Valt het grote scherm weg, dan meldt het speelscherm
**Groot scherm: niet verbonden**. Na een stroomonderbreking kan dat tot een minuut duren.

## Spellen en punten
Per ruimte kan één spel tegelijk actief zijn. Bij een quizsessie komen de punten
per vraag uit de quiz; bij een snel spel stelt de quizmaster één puntenpot in.
Nieuwe spellen beginnen met nul punten. De spelerslijst en persoonlijke
QR-koppelingen blijven aan de ruimte verbonden.

Winnaars worden per vraag bijgehouden. Hun aandeel is steeds de puntenpot van die vraag gedeeld door het aantal winnaars. Een nieuwe scan herverdeelt alle aandelen direct; breukdelen worden intern bewaard en op het scherm afgerond tot twee decimalen. De volgende vraag opent pas wanneer de quizmaster daarvoor kiest. Bij de laatste vraag rondt hij de quiz af. Een eerdere vraag kan tijdens het spel worden geopend, waarna winnaars kunnen worden verwijderd of opnieuw gescand.

Je kunt op het speelscherm kiezen tussen **Normaal** en **Omgekeerd**. Die keuze blijft staan totdat je hem wijzigt en geldt voor de volgende scans in die vraag. Bij omgekeerd scannen wordt de gescande speler uitgesloten; alle andere actieve spelers of ploegen delen dezelfde puntenpot gelijk. Meerdere omgekeerde scans sluiten cumulatief spelers uit. Een scan zonder andere ontvangers wordt geweigerd zonder de scores of idempotency key te wijzigen. De eerste geslaagde scan legt de modus van de vraag vast; normaal en omgekeerd scannen kun je binnen één vraag niet mengen. Bij een volgende vraag kun je weer kiezen.

**Ongedaan** verwijdert de laatste actieve omgekeerde scan als geheel. Via het menu kun je ook een afzonderlijke uitgesloten speler weer toevoegen aan de ontvangers. Als de laatste uitsluiting wordt verwijderd, blijven er geen ontvangers of punten voor die vraag over. De modus blijft daarna vergrendeld. Spelerwijzigingen worden pas bij de volgende omgekeerde scan of correctie verwerkt; eerdere vragen blijven ongewijzigd.

Gestopte spellen worden bewaard onder **Scores** en zijn alleen-lezen. Historische score-events uit oudere versies worden bij de database-upgrade als onveranderbare historische spelresultaten bewaard.

## Back-up en herstel
Maak een back-up met `./scripts/backup.sh`; de dump wordt versleuteld met `BACKUP_PASSPHRASE` uit `.env` en krijgt een SHA-256-controlebestand. Test herstel maandelijks in een afzonderlijke database (zie de README voor het exacte `openssl`- en `pg_restore`-commando). Bewaar back-ups en de passphrase buiten de host en definieer een passend RPO/RTO. Auditgebeurtenissen worden na 90 dagen opgeruimd via `./scripts/retention.sh` (dagelijks inplannen); een hele ruimte verwijder je met `./scripts/purge-room.sh '<ruimtenaam>'`.

## Aanmelden
De spelbediening meldt je aan met de ruimtenaam en het wachtwoord van de
ruimte. Op hetzelfde toestel open je het grote scherm vanaf het
startscherm met **Verbinden** en dan **Groot scherm openen**; dat koppelt zichzelf.
Een ander toestel toont op `/scoreboard.html` een QR-code: kies in datzelfde venster
**Scan de code op het scherm**, scan de tv en bevestig met **Koppelen**. De QR-code alleen
geeft geen toegang: enkel het scherm dat hem aanvroeg krijgt de sessie, en pas nadat een
aangemelde quizmaster bevestigt. Bevestig dus alleen een code die je op je eigen scherm
ziet. Zonder camera gebruik je een **koppelcode** van 8 tekens (**Geen camera? Gebruik een
koppelcode**), die je op het andere toestel intypt. Beide codes zijn 10 minuten geldig en
werken één keer. Een intrekbare `Secure`, `HttpOnly`-cookie bewaart de
aanmelding maximaal 24 uur. Na de login gebruikt de WebSocket alleen een
rolgebonden, eenmalige ticket met een geldigheid van 30 seconden; wachtwoorden
en koppelcodes gaan nooit via de WebSocket. In productie is de cookie
uitsluitend via HTTPS beschikbaar. De spelbediening en het grote scherm hebben elk een
eigen cookie, zodat ze naast elkaar in één browser werken. **Afmelden** en
**Ontkoppelen** trekken alleen de eigen sessie en haar open tickets in. Het
wachtwoord wordt niet in browseropslag bewaard, de laatst gebruikte ruimtenaam
wel. Het grote scherm blijft alleen-lezen, maar wie het gedeelde wachtwoord kent kan ook de
spelbediening openen.

Wijzig een vermoed gelekt wachtwoord via **Instellingen > Wachtwoord wijzigen**, in het menu achter de ruimtenaam. Alle
host- en displaysessies en open koppelcodes worden daarbij ingetrokken. Via
**Alle toestellen afmelden** kan alleen de host alle apparaten ontkoppelen zonder
het wachtwoord te wijzigen.

## Extra hardening
- Database zit uitsluitend op een intern Docker-netwerk en publiceert geen poort.
- PostgreSQL gebruikt SCRAM-SHA-256 en time-outs.
- Hostwachtwoorden gebruiken scrypt + unieke salt + server-pepper.
- Nieuwe ruimtes vereisen minstens 16 tekens; loginpogingen worden persistent begrensd per client-en-ruimtecombinatie. Veel mislukte pogingen van verschillende clients vertragen de ruimte tijdelijk (max. 8 s) in plaats van ze te blokkeren.
- Sessies bevatten een niet-opwaardeerbare `host`- of `display`-rol; muterende HTTP-routes vereisen `host`.
- WebSocket-tickets zijn rolgebonden, gehasht opgeslagen, eenmalig bruikbaar en 30 seconden geldig.
- Per ruimte blijven maximaal 12 actieve sessies; oudere sessies worden ingetrokken.
- CI controleert productiedependencies met `npm audit --audit-level=high`.
- QR-waarden worden gezocht via HMAC en versleuteld met AES-256-GCM opgeslagen.
- SQL is geparameteriseerd; databaseconstraints beschermen integriteit.
- Auditlog gebruikt UTC, correlation IDs en gehashte IP-adressen.
- Strikte Origin-allowlist, CSP, WSS, payload-, login- en berichtlimieten.
- Begrensde, ge-serialiseerde scryptbewerkingen en aparte quotas voor het aanmaken van ruimten.
- Alleen het vast aantal vertrouwde proxyhops bepaalt het clientadres voor rate limiting en auditlogs.
- Containers draaien read-only, zonder extra privileges en met resourcegrenzen.

## Productiechecklist
- Gebruik een actuele, ondersteunde PostgreSQL minor release.
- Configureer TLS op de reverse proxy en eventueel mTLS/TLS tussen app en externe database.
- Centraliseer JSON-logs en maak alerts voor login failures, denied actions en database errors.
- Draai `npm audit --omit=dev`, image scanning, SBOM, SAST en DAST in CI.
- Test restores, rotatie en incident response.
- Laat vóór publieke inzet een onafhankelijke pentest uitvoeren.

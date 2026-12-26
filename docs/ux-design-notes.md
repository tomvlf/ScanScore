# ScoreScan v11 UI/UX — "Quiznight poster"

## Ontwerpdoel

De quizmaster ziet tijdens het spel een rustige "live console": actieve vraag,
camera en scanbevestiging in beeld, met bedieningsknoppen binnen duimbereik.
Beheer (spelers, quizzen, instellingen) zit in eigen, kalmere pagina's.
Het grote scherm is een donkere stage die óf de vraag óf de punten toont.

## Visuele richting

- **Concept "Quiznight poster":** pub-quiz-poster als leidend motief. De host-app
  is warm papier (`#f6efe1`) met inkt (`#211d15`), harde 2px randen. Alleen knoppen
  hebben een offset schaduw, zodat je ziet waarop je kunt tikken; vermiljoen (`#c2402a`) is de actiekleur. Goud (`#d9a421`) is
  voorbehouden aan de koploper.
- **Thema's:** de host-app kent vijf kleurenthema's — Poster (warm papier, licht), Inkt (warme donkere
  inkt), Stage (near-black met amber spotlight), Krijt (schoolbordgroen) en Neon (nachtquiz, violet + cyaan) —
  plus "Automatisch", dat `prefers-color-scheme` volgt. Kiezen gebeurt onder Instellingen → Kleuren; de keuze
  wordt per apparaat bewaard (`localStorage`) en door `public/theme.js` in `<head>` vóór de eerste render op
  `<html data-theme="…">` gezet. De thema's zijn pure `html[data-theme='…']`-overrides van de primitieve
  tokens in `public/css/01-tokens.css`, dus alle componenten verkitualen mee. Het grote scherm is niet gethematiseerd.
- **Groot scherm:** warm near-black (`#0e0c08`) met één ding tegelijk: de
  ruimtenaam, het rondethema, de vraag, het podium of de punten. Geen kopbalk, keuzelijsten, labels, balken of
  voettekst. Goud is voorbehouden aan de koploper en het juiste antwoord. Alles
  schaalt mee met het scherm (`--u`, `--stage-fit` en `--rows`) en niets scrolt.
- **Typografie:** zelf-gehoste variable fonts (CSP `style-src 'self'` staat geen
  CDN toe): _Bricolage Grotesque_ voor display (koppen, merk, grote punten) en
  _Inter_ voor UI; koppen in de host-app zijn fors en bovenkast. Cijfers in
  `tabular-nums`.
- **Labels:** geen labels boven titels.
- **Woorden:** overal dezelfde: groot scherm, stand, speler, quizmaster.
- **Iconen:** één inline SVG-sprite per pagina, consistente lijndikte. Geen emoji
  als icoon.

## Design system (drie lagen in `public/css/01-tokens.css`)

- **Primitief:** kleurpaletten (papier/inkt/vermiljoen/goud/stage), spacing-,
  radius-, type- en motion-schalen.
- **Semantisch:** `--bg`, `--card`, `--text`, `--accent`, `--leader`, `--line`,
  schaduwen, ring — gewisseld per thema (licht/donker host via `prefers-color-scheme` of een
  expliciet `data-theme`, `.displaybody` stage).
- **Component:** `--btn-radius`, `--field-radius`, `--reader-bg`, enz.

## Screenflows

- **Aanmelden:** twee aparte schermen met elk één formulier en één knop, zodat
  Enter altijd doet wat er staat: "Aanmelden" (standaard, laatste ruimtenaam
  ingevuld) en "Nieuwe ruimte maken" (met een voorgesteld wachtwoord). Een derde
  link leidt naar het grote scherm. Een dubbele ruimtenaam geeft een inline hint om
  aan te melden met het bestaande wachtwoord.
- **Startscherm:** Spelen zonder spel toont drie regels (spelers, quiz, groot scherm)
  met "Starten" eronder. Een regel die klaar is, krijgt een groen icoon. De eerste
  quiz staat gekozen.
- **Navigatie:** drie tabbladen (Spelen, Spelers, Quizzen). Scores, groot scherm,
  instellingen en afmelden zitten achter de ruimtenaam (`#roomMenu`).
- **Groot scherm verbinden:** één venster (`#screenDialog`) voor dit toestel en voor een
  ander toestel. De server meldt de bediening hoeveel schermen verbonden zijn
  (`lib/ws/presence.js`); het venster sluit zodra er een bijkomt. De tv toont een
  QR-code (`public/screen-code.js`) en de telefoon scant die, want typen op een tv is
  lastig. De telefoon vraagt altijd om bevestiging en toont daarbij de code. De scanner
  leest op 1280 px, zodat een code ook van op afstand leesbaar is. Een koppelcode
  typen kan nog, maar staat ingeklapt.
- **Spelen:** tijdens een spel vult de
  console het scherm en verdwijnt de navigatie: vraag met het juiste antwoord,
  camera, winnaars en één rode knop onderaan. De knop volgt uit de serverstatus
  (`roundStep()`): Toon antwoord → Toon stand → Volgende vraag / Quiz afronden. Met
  rondes: Toon vraag na het thema, en Toon stand → Toon podium → Volgende ronde na de
  laatste vraag van een ronde. Een ronde is geen apart object: `round_title` (en optioneel
  `round_image_id`) staat op haar eerste vraag
  (`roundInfo()` in `scores.js`). De server zet het thema zelf klaar bij de overgang,
  zodat de nieuwe vraag niet eerst flitst. De
  knop verspringt nooit van plaats. Toont het grote scherm het thema, de stand of het
  podium, dan staat dat in de console op de plaats van de vraag; beide schermen kiezen met
  `boardView()` in `scores.js`. De klok van een vraag (`timeLeft()`) rekent met de
  verstreken tijd die de server meestuurt, zodat beide schermen gelijk aftellen, en
  stopt op 0:00 zonder iets te doen. Alles wat niet elke ronde nodig is, zit in het
  `<dialog>` "Menu". Bekijk je onder Scores een ouder spel, dan toont een
  banner "Naar het lopende spel"; Spelen opent altijd het lopende spel.
- **Spelers:** doorzoekbare roster-kaarten; "Speler toevoegen" opent een
  `<dialog>` met eigen pair-scanner (expliciete camera-overdracht; sluiten
  stopt de scanner).
- **Quizzen:** split-weergave op desktop (lijst links, bewerker rechts,
  sticky), full-screen overlay op mobiel. Validatie toont alle fouten in één
  overzicht in `#quizStatus`; `#quizDirty` toont niet-opgeslagen wijzigingen.
  Afbeeldingen per vraag zijn optioneel.
- **Scores:** spelkeuze (`#gameHistory`) en weergave staan direct op de pagina.
- **Instellingen:** kleurenthema, wachtwoord wijzigen en overal afmelden.

## Beweging (alleen transform/opacity, altijd uit bij `prefers-reduced-motion`)

Pagina-rise-in, metergroei, live-pulse, toast-slide, confetti-sparks. Geen
scroll-jacking of custom cursor.

## Toegankelijkheid

44px+ touchdoelen, zichtbare focusring (`:focus-visible`), skip-link,
`aria-live` statusmeldingen, contrast ≥ 4.5:1, reduced-motion, safe-area insets
op mobiel, bottom-nav op ≤ 650px.

## Integratie

De WebSocket- en HTTP-contracten zijn ongewijzigd, op twee zaken na: drie routes onder
`/api/display/requests` koppelen een scherm via zijn QR-code, en de bediening
krijgt `{type:'screens', connected}` als een groot scherm komt of gaat. `public/index.html`,
`public/css/` (gesplitst in geordende bestanden), `public/app.js`, `public/theme.js`, `public/scoreboard.html`,
`public/scoreboard.js` en `public/scores.js` vormen samen de interface. Enige
serverwijziging: `quiz_questions.image_id` is nullable geworden
(`scripts/schema-upgrades/005-optional-quiz-images.sql` +
`postgres-init/003-schema.sql`) zodat quizafbeeldingen optioneel zijn.

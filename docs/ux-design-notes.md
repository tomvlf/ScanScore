# ScoreScan v11 UI/UX — "Quiznight poster"

## Ontwerpdoel

De quizmaster ziet tijdens het spel een rustige "live console": actieve vraag,
camera en scanbevestiging in beeld, met bedieningsknoppen binnen duimbereik.
Beheer (deelnemers, quizzen, instellingen) zit in eigen, kalmere pagina's.
Het publieke scherm is een warm donkere stage waarop het klassement onder een
amber spotlight staat.

## Visuele richting

- **Concept "Quiznight poster":** pub-quiz-poster als leidend motief. De host-app
  is warm papier (`#f6efe1`) met inkt (`#211d15`), harde 2px randen en offset
  schaduwen; vermiljoen (`#c2402a`) is de actiekleur. Goud (`#d9a421`) is
  voorbehouden aan de koploper.
- **Donkere modus** van de host volgt `prefers-color-scheme` (warme donkere inkt).
- **Publiek scherm:** warm near-black (`#0e0c08`) met amber spotlight-gloed,
  gouden podiumkaart voor plaats 1 en vervaagde backdrop bij "Vraag + beeld".
- **Typografie:** zelf-gehoste variable fonts (CSP `style-src 'self'` staat geen
  CDN toe): _Bricolage Grotesque_ voor display (koppen, merk, grote punten) en
  _Inter_ voor UI; koppen in de host-app zijn fors en bovenkast. Cijfers in
  `tabular-nums`.
- **Labels:** kleine outline pill-tags in bovenkast in plaats van eyebrows.
- **Iconen:** één inline SVG-sprite per pagina, consistente lijndikte. Geen emoji
  als icoon.

## Design system (drie lagen in `public/app.css`)

- **Primitief:** kleurpaletten (papier/inkt/vermiljoen/goud/stage), spacing-,
  radius-, type- en motion-schalen.
- **Semantisch:** `--bg`, `--card`, `--text`, `--accent`, `--leader`, `--line`,
  schaduwen, ring — gewisseld per thema (licht/donker host, `.displaybody` stage).
- **Component:** `--btn-radius`, `--field-radius`, `--reader-bg`, enz.

## Screenflows

- **Aanmelden:** expliciete segmented keuze "Nieuwe ruimte" / "Aanmelden";
  de primaire knop en helptekst wisselen mee. Een dubbele ruimtenaam geeft een
  inline hint om aan te melden met het bestaande wachtwoord.
- **Spelen (live console):** paginakop met puntenchips; vraags stepper
  (`#questionStepper`, klikbaar tijdens een actief spel); display-switch;
  huidige vraag; scanner + winnaars; sticky aktiebalk met "Volgende vraag" /
  "Quiz afronden"; correcties in een uitklapbare balk onderaan. Tijdens een
  actief spel toont een banner bovenaan elke pagina "Naar het actieve spel".
- **Deelnemers:** doorzoekbare roster-kaarten; "Nieuwe deelnemer" opent een
  `<dialog>` met eigen pair-scanner (expliciete camera-overdracht; sluiten
  stopt de scanner).
- **Quizzen:** split-weergave op desktop (lijst links, bewerker rechts,
  sticky), full-screen overlay op mobiel. Validatie toont alle fouten in één
  overzicht in `#quizStatus`; `#quizDirty` toont niet-opgeslagen wijzigingen.
  Afbeeldingen per vraag zijn optioneel.
- **Scores:** spelkeuze (`#gameHistory`) en weergave staan direct op de pagina.
- **Meer:** gegroepeerde kaarten — publiek scherm (link + kopiëren), sessie
  afmelden, wachtwoord wijzigen / alle sessies intrekken.

## Beweging (alleen transform/opacity, altijd uit bij `prefers-reduced-motion`)

Pagina-rise-in, metergroei, live-pulse, toast-slide, confetti-sparks. Geen
scroll-jacking of custom cursor.

## Toegankelijkheid

44px+ touchdoelen, zichtbare focusring (`:focus-visible`), skip-link,
`aria-live` statusmeldingen, contrast ≥ 4.5:1, reduced-motion, safe-area insets
op mobiel, bottom-nav op ≤ 650px.

## Integratie

De WebSocket- en HTTP-contracten zijn ongewijzigd. `public/index.html`,
`public/app.css`, `public/app.js`, `public/scoreboard.html`,
`public/scoreboard.js` en `public/scores.js` vormen samen de interface. Enige
serverwijziging: `quiz_questions.image_id` is nullable geworden
(`scripts/schema-upgrades/005-optional-quiz-images.sql` +
`postgres-init/003-schema.sql`) zodat quizafbeeldingen optioneel zijn.

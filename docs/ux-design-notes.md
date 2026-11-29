# ScoreScan v10 UI/UX — "Spotlight"

## Ontwerpdoel
Tijdens het spel moet de quizmaster bijna uitsluitend drie dingen zien: de actieve vraag, de camera en de bevestiging van een scan. Beheerfuncties blijven op aparte pagina's. Het publieke scherm is een donker "stage"-beeld met spotlight voor tv, laptop of beamer.

## Visuele richting
- **Concept "Spotlight":** één lichtbundel als leidend motief. Op het publieke scherm valt een conische spotlight van boven op het klassement; in de lichte studio is de login-hero een miniatuur van dat podium. Goud is voorbehouden aan de koploper.
- **Spelstudio (host):** licht papier (`#f6f5fb`) met zachte violet/amber aurora-washes, glazen header, witte kaarten met haarlijnranden en gelaagde schaduwen. Donkere modus volgt het systeem (`prefers-color-scheme`).
- **Publiek scherm:** near-black indigo (`#07070f`) met spotlight-gloed, fijn grid (gemaskeerd naar boven), glazen podiumkaarten en goud voor plaats 1.
- **Merktaal:** violet (`#6d4aff`) voor actie, goud (`#f7c04a`) voor de winnaar, mint (`#0fa968`) voor succes/live. Afgeronde vlakken, dunne randen, gloedschaduwen in plaats van zware kaders.

## Design system (drie lagen in `public/app.css`)
- **Primitief:** kleur-rampen (violet/goud/mint/rood/neutraal/stage), spacing-, radius-, type- en motion-schalen.
- **Semantisch:** `--bg`, `--surface`, `--ink`, `--brand`, `--gold`, `--ok`, `--bad`, `--line`, schaduwen, ring — gewisseld per thema (licht host, donker host, `.displaybody` stage).
- **Component:** `--btn-primary-bg`, `--card-radius`, `--field-radius`, `--reader-bg`, enz.
- **Typografie:** zelf-gehoste variable fonts (CSP `style-src 'self'` staat geen CDN toe): *Bricolage Grotesque* voor display (koppen, merk, grote punten) en *Inter* voor UI; cijfers in `tabular-nums`. Bestanden: `public/fonts/*.woff2` (latin), geserveerd als `font/woff2`.
- **Labels:** kleine tinted pill-tags met een dot in plaats van tracked-out ALL-CAPS eyebrows.
- **Iconen:** één inline SVG-sprite per pagina, consistente lijndikte. Geen emoji als icoon.

## Beweging (alleen transform/opacity, altijd uit bij `prefers-reduced-motion`)
Pagina-rise-in, staggered podium-kaarten, metergroei, scanlijn in de reader, live-pulse, toast-slide, confetti-sparks, aurora op de login. Geen scroll-jacking of custom cursor: het is een bedieningsconsole, geen marketingpagina.

## Belangrijkste superficiële ingrepen in v10
- Login: editorial hero met display-type, feature-rijen en een geanimeerde miniatuur van het live klassement (donkere stage met spotlight-kegel en balken).
- Spelpagina: stat-chips met display-cijfers, pilvormige pool-info, segmented control voor het publieke scherm, dark reader met scanframe + scanlijn.
- Scores: podium met goud accent voor de koploper, relatieve meters, plakkerige tabelkoppen bij "per vraag".
- Publiek scherm: enorm display-klassement met gradiëntkop, glazen podium, ranglijst vanaf plaats 4, en full-stage "Vraag + beeld" modus met vervaagde backdrop.
- Toegankelijkheid: 44px+ touchdoelen, zichtbare focusring, skip-link, `aria-live` statusmeldingen, contrast ≥ 4.5:1, reduced-motion, safe-area insets op mobiel.

## Integratie
De WebSocket- en HTTP-contracten zijn ongewijzigd. `public/index.html`, `public/app.css`, `public/app.js`, `public/scoreboard.html`, `public/scoreboard.js` en `public/scores.js` vormen samen de interface; `app.js`/`scoreboard.js`/`scores.js`/`session.js` zijn qua gedrag ongewijzigd. Enige serverwijziging: `.woff2` MIME-type toegevoegd voor de zelf-gehoste fonts.

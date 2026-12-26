'use strict';

/* Suggested passwords for a new room: four Dutch words and two digits, such as
   "sneeuw-lamp-koffie-tak-42". Easy to read out loud and type on a phone, and
   always long enough for the server's password rules. Classic script loaded by
   index.html before host/login.js. */

const PASSPHRASE_WORDS = `
  aap appel arend avond baard bakker bal banaan band bank bever bezem bij blad blik bloem boek boer bol boom boot
  bord borstel bos boter brief bril broek brood brug bus cactus cirkel citroen dak das deken deur dijk doek dolfijn
  doos dorp douche draak draad duif duin eend egel eiland emmer ezel feest fiets film fles fluit fontein forel fruit
  gans garage geit gitaar glas gordijn gras grot haan haard hamer hamster handdoek haven heg helm hert heuvel hoed
  hond honing hooi horloge huis iglo inkt jas juni kaars kaas kachel kade kameel kano kapper kast kat kegel kelder
  kers ketel kikker kist klas klaver klok knoop koe koek koffer koffie kok kom komeet konijn koor kraan krant krekel
  kroon kruik kubus kussen laars ladder lamp lantaarn lepel lente lied lift linde loep lucht maan maand mand markt
  mast matroos meer melk merel meubel mier molen mosterd motor muis munt museum muts muur naald nacht nest neus noot
  oever olifant oranje oven paard pad palm pan panda papier paraplu park parel pauw peer pen peper piano pijl pinda
  plank plant poes pomp pont poort potlood puzzel raam radijs radio raket regen reiger ring rivier robot rok roos
  sjaal slak slee sleutel sneeuw soep sok spiegel spin sprong stad ster stoel storm straat strand struik suiker
  tafel tak tand tapijt taxi tent thee tijger toren tractor trap trein trommel tuin uil vaas vis vlag vlieger vlinder
  vloer voet vogel vork vos wafel wagen water weide wiel wolk wortel zalm zand zebra zee zeep zeil zomer zon zwaan
`
  .trim()
  .split(/\s+/);

/* Uniform random number below max; values past the last full range are redrawn. */
function randomBelow(max) {
  const limit = Math.floor(0x100000000 / max) * max;
  const value = new Uint32Array(1);
  do crypto.getRandomValues(value);
  while (value[0] >= limit);
  return value[0] % max;
}

/* The server refuses a password that contains the room name: "koffie" may not
   be in the suggestion for a room called Koffie. */
function containsRoomName(phrase, roomName) {
  const plain = text =>
    text
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '');
  const name = plain(roomName);
  return name !== '' && plain(phrase).includes(name);
}

function suggestPassphrase(roomName = '') {
  let phrase;
  for (let attempt = 0; attempt < 50; attempt++) {
    const words = Array.from({ length: 4 }, () => PASSPHRASE_WORDS[randomBelow(PASSPHRASE_WORDS.length)]);
    phrase = `${words.join('-')}-${10 + randomBelow(90)}`;
    if (new Set(words).size === 4 && !containsRoomName(phrase, roomName)) break;
  }
  return phrase;
}

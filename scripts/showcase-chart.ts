/**
 * The showcase page's chart (scripts/build-presentation.ts): a drilling station, short enough
 * to read at a glance. Its simulation is also the page's screenshot (docs/presentation/app.jpg).
 */
export const SHOWCASE_CHART = [
  'program perceuse "Poste de perçage"',
  "",
  "sfc cycle",
  'init attente "Attente d\'une pièce"',
  "-- piece_presente AND depart",
  'step serrage "Serrer la pièce"',
  "  on pince",
  "-- pince_fermee",
  'step percage 4s "Percer"',
  "  on moteur, descente",
  "-- bas_atteint OR percage.done",
  'step remontee "Remonter le foret"',
  "  on moteur, montee",
  "-- haut_atteint",
  'step desserrage "Libérer la pièce"',
  "-- after 1s -> attente",
  "",
].join("\n");

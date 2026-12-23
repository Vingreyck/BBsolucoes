/** O nome de cada portal como a equipe o conhece. */
export const FABRICANTE_ROTULO: Record<string, string> = {
  growatt: "Growatt",
  huawei: "Huawei FusionSolar",
  solis: "SolisCloud",
  foxess: "FoxESS",
  hoymiles: "Hoymiles",
  solarportal_plus: "SolarPortal+ (GoodWe)",
  nep: "NEP",
  outro: "Outro",
};

/** Os portais que o coletor sabe ler. Conta dos outros existe só para organizar as usinas. */
export const TEM_COLETOR: ReadonlySet<string> = new Set(["growatt", "huawei", "solis", "foxess"]);

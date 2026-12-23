import { inflateRawSync } from "node:zlib";

import ExcelJS from "exceljs";

import { numeroEmTexto } from "@/estoque/regras";

/**
 * Abre a planilha que alguém enviou pela tela (carga inicial do estoque, lista
 * de preços do distribuidor) e devolve as linhas como texto.
 *
 * Um `.xlsx` é um zip, e 10 MB de zip podem virar gigabytes quando abertos: o
 * limite de tamanho do envio não protege a memória do site, que é um processo
 * só para todo mundo. Por isso cada parte é aberta antes com teto, sem guardar
 * nada, e a planilha só chega ao leitor se couber.
 */

/** Aberta, uma planilha de verdade com milhares de linhas não passa de poucas dezenas de MB. */
export const ABERTA_MAXIMA = 100 * 1024 * 1024;

/** Recusa com a frase que aparece na tela. */
export class PlanilhaRecusada extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "PlanilhaRecusada";
  }
}

const NAO_ABRIU = "Não deu para abrir a planilha. Salve como .xlsx (Excel) ou .csv e tente de novo.";
const GRANDE_DEMAIS = "A planilha é grande demais quando aberta. Deixe só a aba dos itens e tente de novo.";

const FIM_DO_ZIP = 0x06054b50;
const ENTRADA_DO_INDICE = 0x02014b50;
const ENTRADA_LOCAL = 0x04034b50;

/**
 * Quantos bytes o zip ocupa aberto, abrindo cada parte com teto.
 *
 * O tamanho que o próprio zip declara não vale como prova — é justamente o que
 * um arquivo malicioso mente. O índice só serve para achar as partes.
 */
export function tamanhoAberto(zip: Buffer, teto = ABERTA_MAXIMA): number {
  // O fecho do zip fica no final, seguido de um comentário de até 64 KB.
  let fim = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) {
    if (zip.readUInt32LE(i) === FIM_DO_ZIP) {
      fim = i;
      break;
    }
  }
  if (fim < 0) throw new PlanilhaRecusada(NAO_ABRIU);

  const partes = zip.readUInt16LE(fim + 10);
  let p = zip.readUInt32LE(fim + 16);
  let total = 0;
  try {
    for (let n = 0; n < partes; n++) {
      if (zip.readUInt32LE(p) !== ENTRADA_DO_INDICE) throw new PlanilhaRecusada(NAO_ABRIU);
      const metodo = zip.readUInt16LE(p + 10);
      const comprimido = zip.readUInt32LE(p + 20);
      const local = zip.readUInt32LE(p + 42);
      if (zip.readUInt32LE(local) !== ENTRADA_LOCAL) throw new PlanilhaRecusada(NAO_ABRIU);
      const inicio = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const dados = zip.subarray(inicio, inicio + comprimido);

      if (metodo === 0) total += dados.length;
      else if (metodo === 8) total += inflateRawSync(dados, { maxOutputLength: Math.max(1, teto - total) }).length;
      else throw new PlanilhaRecusada(NAO_ABRIU);
      if (total > teto) throw new PlanilhaRecusada(GRANDE_DEMAIS);

      p += 46 + zip.readUInt16LE(p + 28) + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
    }
  } catch (e) {
    if (e instanceof PlanilhaRecusada) throw e;
    if ((e as { code?: string })?.code === "ERR_BUFFER_TOO_LARGE") throw new PlanilhaRecusada(GRANDE_DEMAIS);
    throw new PlanilhaRecusada(NAO_ABRIU);
  }
  return total;
}

/**
 * A célula do ExcelJS como texto (fórmula vira o resultado; texto rico, o texto).
 * Número sai com vírgula: "3.875" seria lido como três mil oitocentos e setenta e cinco.
 */
function celula(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return numeroEmTexto(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object" && "result" in v) return celula((v as { result: unknown }).result);
  if (typeof v === "object" && "richText" in v) return (v as { richText: { text: string }[] }).richText.map((r) => r.text).join("");
  if (typeof v === "object" && "text" in v) return String((v as { text: unknown }).text ?? "");
  return String(v);
}

/** As linhas preenchidas do `.xlsx`: da primeira aba, ou da que tem mais linhas. */
export async function linhasDoXlsx(conteudo: Buffer, qual: "primeira" | "maior" = "primeira"): Promise<string[][]> {
  tamanhoAberto(conteudo);
  const livro = new ExcelJS.Workbook();
  try {
    await livro.xlsx.load(conteudo as unknown as ArrayBuffer);
  } catch {
    throw new PlanilhaRecusada(NAO_ABRIU);
  }
  const aba =
    qual === "maior"
      ? [...livro.worksheets].sort((a, b) => b.actualRowCount - a.actualRowCount)[0]
      : livro.worksheets[0];
  const linhas: string[][] = [];
  aba?.eachRow({ includeEmpty: false }, (linha) => {
    const celulas: string[] = [];
    linha.eachCell({ includeEmpty: true }, (c, i) => {
      celulas[i - 1] = celula(c.value);
    });
    linhas.push(Array.from(celulas, (c) => c ?? ""));
  });
  return linhas;
}

/** O texto do CSV. O Excel em português salva em Windows-1252; acento quebrado em UTF-8 denuncia. */
export function textoDoCsv(conteudo: Buffer): string {
  const utf8 = conteudo.toString("utf8");
  return utf8.includes("\uFFFD") ? new TextDecoder("windows-1252").decode(conteudo) : utf8;
}

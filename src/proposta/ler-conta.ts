/**
 * Lê a conta de luz (foto ou PDF) com a IA do Selebi (Claude, `ia/claude.ts`)
 * e devolve o que a proposta precisa: o histórico de consumo de cada mês, o
 * número da unidade, a classe, a ligação, a distribuidora e a tarifa que a
 * conta cobra.
 *
 * Liga com `ANTHROPIC_API_KEY` no `.env`. Sem a chave, a tela diz como ligar e
 * o consumo se digita. O PDF vai inteiro (o Claude lê as páginas, até as
 * escaneadas); a foto vai como imagem.
 *
 * O histórico passa por `conferirHistorico`: o consumo do mês, em destaque na
 * conta, tem de bater com o mês de referência, ou o histórico é desvirado ou
 * vem com um aviso para conferir.
 */

import { z } from "zod";

import { iaLigada, imagemParaIa, pdfParaIa, perguntarAoClaude, type ParteDoPedido } from "@/ia/claude";

import type { ContaDeLuzLida } from "./assistente";

const Conta = z.object({
  legivel: z.boolean().describe("É uma conta de energia elétrica e dá para ler os números."),
  distribuidora: z.string().nullable().describe("Nome da distribuidora, como na conta (ex.: Energisa Sergipe, Sulgipe)."),
  numeroUc: z.string().nullable().describe("Número da unidade consumidora / código da instalação."),
  titular: z.string().nullable().describe("Nome do titular."),
  cidade: z.string().nullable().describe("Cidade do endereço da instalação."),
  classe: z.enum(["residencial", "rural", "comercial", "industrial", "outra"]).nullable().describe("Classe de consumo."),
  ligacao: z.enum(["monofasico", "bifasico", "trifasico"]).nullable().describe("Tipo de ligação (fases)."),
  mesReferencia: z.string().nullable().describe("Mês de referência da conta, AAAA-MM."),
  historico: z
    .array(z.object({ mes: z.string().describe("AAAA-MM"), kwh: z.number() }))
    .describe("O histórico de consumo (os últimos meses), um item por mês, incluindo o mês de referência."),
  consumoDoMes: z.number().nullable().describe("Consumo faturado no mês de referência (kWh): o número em destaque da conta, leitura atual menos a anterior."),
  tarifaComImpostos: z.number().nullable().describe("Preço por kWh com tributos (R$/kWh), se a conta mostrar."),
  valorTotal: z.number().nullable().describe("Valor total a pagar (R$)."),
  observacao: z.string().nullable().describe("O que atrapalhou a leitura, em uma frase; null se nada."),
});

/** A conta como o Claude devolve, antes da conferência. */
export type ContaRespondida = z.infer<typeof Conta>;

const INSTRUCOES =
  "Você lê contas de energia elétrica do Brasil e preenche os campos pedidos. " +
  "O histórico de consumo costuma estar num gráfico de barras ou numa tabela com os meses (ex.: OUT/26 512). " +
  "Cada kWh do histórico vai com o mês escrito junto da sua barra ou linha, sem trocar a ordem; o mês de referência tem de dar o mesmo kWh do consumo do mês. " +
  "Use só o que está escrito na conta: campo que não aparece fica null, e o histórico só com os meses que dá para ler. " +
  "Meses no formato AAAA-MM; kWh e valores como número.";

export function leituraDeContaLigada(): boolean {
  return iaLigada();
}

const MESES_ABREV = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

/**
 * "2026-10", "10/2026", "OUT/26", "out/2026", "outubro de 2026" → "2026-10".
 * O modelo às vezes devolve o mês como está escrito na conta. Nulo se não for mês.
 */
export function mesDaConta(t: string): string | null {
  const s = t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  let m = s.match(/^(\d{4})-(\d{1,2})$/);
  if (m) return valido(Number(m[1]), Number(m[2]));
  m = s.match(/^(\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (m) return valido(ano(m[2]), Number(m[1]));
  m = s.match(/^([a-z]{3})[a-z]*\.?(?:\s*(?:\/|-|de)?\s*)(\d{2}|\d{4})$/);
  if (m) {
    const i = MESES_ABREV.indexOf(m[1]);
    return i < 0 ? null : valido(ano(m[2]), i + 1);
  }
  return null;
}
const ano = (a: string) => (a.length === 2 ? 2000 + Number(a) : Number(a));
const valido = (a: number, mes: number) => (a >= 2000 && a <= 2100 && mes >= 1 && mes <= 12 ? `${a}-${String(mes).padStart(2, "0")}` : null);

const mesCurto = (mes: string) => `${MESES_ABREV[Number(mes.slice(5, 7)) - 1]}/${mes.slice(0, 4)}`;

/**
 * Confere o histórico com o consumo do mês, que a conta mostra em destaque.
 *
 * Lendo o gráfico de barras, o modelo às vezes pareia os valores com os meses
 * na ordem trocada (o mais novo de um lado, o mais velho do outro). Aí o pico
 * do verão cai no inverno e o gráfico da proposta sai de cabeça para baixo.
 * Se o mês de referência não bate e a ordem desvirada bate, desvira; se nada
 * bate, devolve o histórico como veio e um aviso para conferir.
 */
export function conferirHistorico(
  historico: ContaDeLuzLida["historico"],
  mesReferencia: string | null,
  consumoDoMes: number | null,
): { historico: ContaDeLuzLida["historico"]; aviso: string | null } {
  const ordenado = [...historico].sort((a, b) => (a.mes < b.mes ? -1 : a.mes > b.mes ? 1 : 0));
  if (!mesReferencia || consumoDoMes === null || ordenado.length < 3) return { historico: ordenado, aviso: null };
  const bate = (kwh: number) => Math.abs(kwh - consumoDoMes) <= Math.max(1, consumoDoMes * 0.02);
  const i = ordenado.findIndex((h) => h.mes === mesReferencia);
  if (i < 0) {
    // O mês de referência fora do histórico: entra se for o mais novo.
    if (mesReferencia > ordenado[ordenado.length - 1].mes) return { historico: [...ordenado, { mes: mesReferencia, kwh: consumoDoMes }], aviso: null };
    return { historico: ordenado, aviso: `Confira o consumo mês a mês com a conta: ${mesCurto(mesReferencia)} não veio no histórico.` };
  }
  if (bate(ordenado[i].kwh)) return { historico: ordenado, aviso: null };
  const desvirado = ordenado.map((h, j) => ({ mes: h.mes, kwh: ordenado[ordenado.length - 1 - j].kwh }));
  if (bate(desvirado[i].kwh)) {
    return { historico: desvirado, aviso: "O histórico veio com os meses na ordem trocada e foi desvirado. Confira o consumo mês a mês com a conta." };
  }
  return {
    historico: ordenado,
    aviso: `Confira o consumo mês a mês com a conta: o histórico dá ${Math.round(ordenado[i].kwh)} kWh em ${mesCurto(mesReferencia)}, e a conta cobra ${Math.round(consumoDoMes)} kWh.`,
  };
}

/** A resposta do Claude (já no formato do esquema) vira a conta lida, ou o motivo de não dar. */
export function contaDaResposta(c: ContaRespondida): { conta: ContaDeLuzLida } | { erro: string } {
  if (!c.legivel) return { erro: c.observacao ? `Não deu para ler a conta: ${c.observacao}` : "A imagem não parece uma conta legível." };
  const lidos: ContaDeLuzLida["historico"] = [];
  for (const h of c.historico) {
    const mes = mesDaConta(h.mes);
    if (mes && Number.isFinite(h.kwh) && h.kwh >= 0 && h.kwh < 1_000_000) lidos.push({ mes, kwh: h.kwh });
  }
  const mesReferencia = c.mesReferencia ? mesDaConta(c.mesReferencia) : null;
  const consumoDoMes = c.consumoDoMes !== null && c.consumoDoMes > 0 && c.consumoDoMes < 1_000_000 ? c.consumoDoMes : null;
  const { historico, aviso } = conferirHistorico(lidos, mesReferencia, consumoDoMes);
  return {
    conta: {
      distribuidora: c.distribuidora,
      numeroUc: c.numeroUc?.replace(/\D/g, "") || null,
      titular: c.titular,
      cidade: c.cidade,
      classe: c.classe,
      ligacao: c.ligacao,
      mesReferencia,
      historico,
      consumoDoMes,
      aviso,
      tarifaComImpostos: c.tarifaComImpostos !== null && c.tarifaComImpostos > 0 && c.tarifaComImpostos < 10 ? c.tarifaComImpostos : null,
      valorTotal: c.valorTotal,
      observacao: c.observacao,
    },
  };
}

/** Lê a conta. Erro em palavras para a tela quando não dá. */
export async function lerContaDeLuz(conteudo: Uint8Array, mime: string): Promise<{ conta: ContaDeLuzLida } | { erro: string }> {
  let arquivo: ParteDoPedido | null;
  if (mime === "application/pdf") arquivo = pdfParaIa(conteudo);
  else if (/^image\//.test(mime)) {
    arquivo = await imagemParaIa(conteudo, mime);
    if (!arquivo) return { erro: "A foto não abriu ou é grande demais. Envie em JPEG ou PNG, ou o PDF da conta." };
  } else return { erro: "A conta precisa ser foto (JPEG, PNG) ou PDF." };

  const r = await perguntarAoClaude({
    instrucoes: INSTRUCOES,
    conteudo: [arquivo, { type: "text", text: "Leia esta conta de energia." }],
    formato: Conta,
    oQue: "a conta",
  });
  if ("erro" in r) return { erro: `${r.erro} Por ora, digite o consumo.` };
  return contaDaResposta(r.resposta);
}

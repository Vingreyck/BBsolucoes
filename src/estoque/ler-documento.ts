/**
 * Lê a nota fiscal ou o pedido do fornecedor e devolve os itens para a
 * conferência da entrada no estoque.
 *
 * - **XML da NF-e**: lido direto, sem IA (`regras.ts`). Os itens da lista e os
 *   escritos na observação se juntam ali.
 * - **Foto ou PDF**: vai para a IA do Selebi (Claude, `ia/claude.ts`), com a
 *   resposta presa a um esquema. O PDF vai inteiro: todas as páginas, até as
 *   escaneadas.
 *
 * O cuidado das notas da empresa: **vem um item só na lista ("KIT GERADOR…") e
 * os componentes nas informações complementares ou em linhas abaixo**. As
 * instruções dizem isso com todas as letras e pedem os dois lugares, marcando
 * de onde veio cada item; a junção (`juntarListaEObservacao`) tira o kit da
 * conta para ele não entrar junto com os próprios componentes.
 *
 * O documento vai para a Anthropic só nesta chamada; o Selebi guarda o arquivo
 * no Drive e os itens que viraram estoque.
 */

import { z } from "zod";

import type { LinhaDaEntrada } from "@/db/schema/estoque";
import { iaLigada, imagemParaIa, pdfParaIa, perguntarAoClaude, type ParteDoPedido } from "@/ia/claude";

import {
  arredondar,
  ehXmlDeNota,
  itensDoTexto,
  juntarItensDaNota,
  juntarListaEObservacao,
  lerXmlDaNota,
  normalizarUnidade,
} from "./regras";

/** O texto livre da nota que vai para a IA quando o XML não separou o kit. */
const TEXTO_MAXIMO = 20_000;

export type PapelDoArquivo = "nota" | "pedido";

export interface DocumentoLido {
  numero: string | null;
  fornecedor: string | null;
  cnpjFornecedor: string | null;
  emitidaEm: string | null;
  chaveAcesso: string | null;
  valorTotal: number | null;
  linhas: LinhaDaEntrada[];
  leitura: "xml" | "ia";
  aviso: string | null;
}

const Item = z.object({
  descricao: z.string().describe("Descrição do produto como está escrita."),
  quantidade: z.number(),
  unidade: z.string().nullable().describe("Unidade (UN, M, PC, KG, CX, RL, PAR…)."),
  codigo: z.string().nullable().describe("Código do produto, se houver."),
  valorUnitario: z.number().nullable().describe("Valor unitário (R$), se houver."),
  origem: z.enum(["lista", "observacao"]).describe("lista = tabela de itens; observacao = informações complementares ou texto abaixo de um item."),
  resumoDoKit: z.boolean().describe("true quando este item da tabela é um kit/gerador cujos componentes estão escritos na observação."),
});

const Documento = z.object({
  legivel: z.boolean().describe("É uma nota fiscal (DANFE) ou um pedido de compra e dá para ler os itens."),
  numero: z.string().nullable().describe("Número da nota ou do pedido."),
  fornecedor: z.string().nullable().describe("Razão social de quem vendeu (emitente)."),
  cnpjFornecedor: z.string().nullable().describe("CNPJ de quem vendeu, só os números."),
  emitidaEm: z.string().nullable().describe("Data de emissão, AAAA-MM-DD."),
  chaveAcesso: z.string().nullable().describe("Chave de acesso da NF-e, 44 dígitos, só os números."),
  valorTotal: z.number().nullable().describe("Valor total do documento (R$)."),
  itens: z
    .array(Item)
    .describe("TODOS os produtos: os da tabela de itens E os escritos nas informações complementares / observação / dados adicionais / linhas de texto abaixo de um item."),
  observacao: z.string().nullable().describe("O que atrapalhou a leitura, em uma frase; null se nada."),
});

/** O documento como o Claude devolve, antes da junção da lista com a observação. */
export type DocumentoRespondido = z.infer<typeof Documento>;

const INSTRUCOES =
  "Você lê notas fiscais (DANFE) e pedidos de compra de material de energia solar do Brasil e preenche os campos pedidos. " +
  "ATENÇÃO: muitas notas trazem UM item só na tabela (por exemplo 'KIT GERADOR FOTOVOLTAICO 5,5 KWP') e os componentes " +
  "(módulos, inversor, string box, cabos, conectores, estrutura) escritos nas INFORMAÇÕES COMPLEMENTARES / observação ou em linhas de texto abaixo do item. " +
  "Liste os itens dos DOIS lugares: os da tabela com origem 'lista' e os do texto com origem 'observacao', cada um com a sua quantidade. " +
  "Marque resumoDoKit = true no item da tabela que é o kit cujos componentes vieram no texto. " +
  "Não invente item: texto sem quantidade (aviso de tributos, Simples Nacional, dados de pagamento, transportadora) não é item. " +
  "Quantidades e valores como número. Campo que não aparece fica null.";

export function leituraLigada(): boolean {
  return iaLigada();
}

function dataIso(t: string | null): string | null {
  if (!t) return null;
  const s = t.trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

function soDigitos(t: string | null, tamanho: number): string | null {
  const d = (t ?? "").replace(/\D/g, "");
  return d.length === tamanho ? d : null;
}

function comoPedido(linhas: LinhaDaEntrada[]): LinhaDaEntrada[] {
  return linhas.map((l) => ({ ...l, origem: "pedido" }));
}

/** A resposta do Claude (já no formato do esquema) vira o documento lido, ou o motivo de não dar. */
export function documentoDaResposta(d: DocumentoRespondido, papel: PapelDoArquivo): { lido: DocumentoLido } | { erro: string } {
  if (!d.legivel) return { erro: d.observacao ? `Não deu para ler: ${d.observacao}` : "O arquivo não parece uma nota ou um pedido legível." };

  const validos = d.itens.filter((i) => i.descricao.trim().length >= 2 && Number.isFinite(i.quantidade) && i.quantidade > 0 && i.quantidade <= 100_000);
  const lista = validos
    .filter((i) => i.origem === "lista")
    .map((i) => ({
      codigo: i.codigo?.trim() || null,
      descricao: i.descricao.trim(),
      quantidade: arredondar(i.quantidade),
      unidade: normalizarUnidade(i.unidade),
      valorUnitario: i.valorUnitario !== null && i.valorUnitario >= 0 ? i.valorUnitario : null,
      resumoDoKit: i.resumoDoKit,
    }));
  const escritos = validos
    .filter((i) => i.origem === "observacao")
    .map((i) => ({ descricao: i.descricao.trim(), quantidade: arredondar(i.quantidade), unidade: normalizarUnidade(i.unidade) }));
  const linhas = juntarListaEObservacao(lista, escritos);
  if (!linhas.length) return { erro: "A leitura não achou nenhum item. Lance os itens à mão." };

  return {
    lido: {
      numero: d.numero?.trim() || null,
      fornecedor: d.fornecedor?.trim() || null,
      cnpjFornecedor: soDigitos(d.cnpjFornecedor, 14),
      emitidaEm: dataIso(d.emitidaEm),
      chaveAcesso: papel === "nota" ? soDigitos(d.chaveAcesso, 44) : null,
      valorTotal: d.valorTotal !== null && d.valorTotal >= 0 ? d.valorTotal : null,
      linhas: papel === "pedido" ? comoPedido(linhas) : linhas,
      leitura: "ia",
      aviso: d.observacao?.trim() || null,
    },
  };
}

async function perguntarAIa(conteudo: ParteDoPedido[], papel: PapelDoArquivo): Promise<{ lido: DocumentoLido } | { erro: string }> {
  const r = await perguntarAoClaude({ instrucoes: INSTRUCOES, conteudo, formato: Documento, oQue: "o documento" });
  if ("erro" in r) return { erro: `${r.erro} Mande o XML da nota ou lance os itens à mão.` };
  return documentoDaResposta(r.resposta, papel);
}

/**
 * Lê o arquivo enviado. `mime` é o tipo reconhecido pelo conteúdo (nunca o
 * declarado pelo navegador): application/xml, application/pdf ou image/*.
 */
export async function lerDocumentoDeEntrada(
  conteudo: Uint8Array,
  mime: string,
  papel: PapelDoArquivo,
): Promise<{ lido: DocumentoLido } | { erro: string }> {
  if (mime === "application/xml") {
    const nota = lerXmlDaNota(Buffer.from(conteudo).toString("utf8"));
    if (!nota) return { erro: "O XML não é de uma NF-e (falta o infNFe)." };
    let linhas = juntarItensDaNota(nota.itens, nota.observacao);
    let aviso: string | null = null;

    // A nota de um item só, com texto na observação que o leitor não entendeu:
    // pede à IA só o texto (barato), para não perder os componentes do kit.
    const textoLivre = [nota.observacao, ...nota.itens.map((i) => i.informacaoAdicional)].filter(Boolean).join("\n");
    const naoAchou = !linhas.some((l) => l.origem === "observacao") && !itensDoTexto(textoLivre).length;
    if (naoAchou && nota.itens.length === 1 && textoLivre.replace(/\s/g, "").length >= 30) {
      if (leituraLigada()) {
        const r = await perguntarAIa(
          [
            {
              type: "text",
              text:
                `Esta é uma NF-e com um item só na lista: "${nota.itens[0].descricao}" (${nota.itens[0].quantidade} ${nota.itens[0].unidade}). ` +
                `Abaixo, as informações complementares. Liste os componentes escritos nelas com origem 'observacao', e o item da lista com origem 'lista'.\n\n${textoLivre.slice(0, TEXTO_MAXIMO)}`,
            },
          ],
          "nota",
        );
        if ("lido" in r && r.lido.linhas.some((l) => l.origem === "observacao")) {
          linhas = juntarListaEObservacao(
            nota.itens.map(({ informacaoAdicional: _i, ...i }) => i),
            r.lido.linhas.filter((l) => l.origem === "observacao").map((l) => ({ descricao: l.descricao, quantidade: l.quantidade, unidade: l.unidade })),
          );
          aviso = "Os componentes do kit vieram na observação e foram lidos pela IA: confira as quantidades.";
        } else {
          aviso =
            "A nota tem um item só e um texto na observação que não virou itens" +
            ("erro" in r ? " (a leitura com IA falhou agora)" : "") +
            ". Se for um kit, lance os componentes à mão ou mande a nota de novo mais tarde.";
        }
      } else {
        aviso = "A nota tem um item só e um texto na observação que não deu para separar em itens. Confira e lance à mão o que faltar.";
      }
    }
    if (!linhas.length) return { erro: "O XML não tem nenhum item." };
    return {
      lido: {
        numero: nota.numero,
        fornecedor: nota.fornecedor,
        cnpjFornecedor: nota.cnpjFornecedor,
        emitidaEm: nota.emitidaEm,
        chaveAcesso: nota.chaveAcesso,
        valorTotal: nota.valorTotal,
        linhas,
        leitura: "xml",
        aviso,
      },
    };
  }

  const nome = papel === "nota" ? "Nota fiscal (DANFE)" : "Pedido de compra";
  if (mime === "application/pdf") {
    return perguntarAIa([pdfParaIa(conteudo), { type: "text", text: `Leia este documento: ${nome.toLowerCase()} em PDF.` }], papel);
  }

  if (/^image\/(jpeg|png|webp)$/.test(mime)) {
    const imagem = await imagemParaIa(conteudo, mime);
    if (!imagem) return { erro: "A foto não abriu ou é grande demais. Tire outra com menos resolução, ou mande o PDF ou o XML." };
    return perguntarAIa([imagem, { type: "text", text: `Leia este documento: ${nome.toLowerCase()}.` }], papel);
  }
  if (mime === "image/heic") return { erro: "Foto em HEIC (iPhone) a leitura não abre. Envie em JPEG ou o PDF." };
  return { erro: "Envie o XML da nota, o PDF ou uma foto (JPEG ou PNG)." };
}

/** O tipo do arquivo pelo conteúdo: o XML da NF-e, ou o que o dossiê reconhece. Nulo se não servir. */
export function tipoDoArquivoDeEntrada(conteudo: Uint8Array, reconhecido: { mime: string; extensao: string } | null): { mime: string; extensao: string } | null {
  if (ehXmlDeNota(conteudo)) return { mime: "application/xml", extensao: ".xml" };
  if (!reconhecido) return null;
  return /^(application\/pdf|image\/(jpeg|png|webp|heic))$/.test(reconhecido.mime) ? reconhecido : null;
}

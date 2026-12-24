/**
 * As contas do estoque que não precisam de banco, para o `testar-regras.ts`
 * conferir sozinho:
 *
 * - ler o XML da NF-e (itens de `det/prod`, a observação, o fornecedor);
 * - tirar itens do texto da observação — **as notas da empresa vêm com um item
 *   só ("KIT GERADOR…") e os componentes escritos nas informações
 *   complementares**, então a lista de verdade está no texto;
 * - juntar a lista e a observação sem contar o kit duas vezes;
 * - sugerir o item do estoque e o modelo do catálogo para cada linha;
 * - quanto lançar (ou estornar) para a baixa da OS bater com o que foi usado.
 */

import type { LinhaDaEntrada } from "@/db/schema/estoque";

// ------------------------------------------------------------------ números

/** "1.234,5" → 1234.5; "10.0000" (XML) → 10; "1,5" → 1.5. Nulo se não for número. */
export function numeroBr(bruto: string | number | null | undefined): number | null {
  if (typeof bruto === "number") return Number.isFinite(bruto) ? bruto : null;
  if (!bruto) return null;
  let s = String(bruto).trim().replace(/\s/g, "");
  if (!s) return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  // "1.234" é mil duzentos e trinta e quatro; "0.500" só pode ser meio.
  else if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * O número escrito como se escreve aqui: 3.875 vira "3,875". Serve para mandar
 * um número por texto (campo escondido, célula de planilha) sem que ele volte
 * mil vezes maior: em "3.875" o ponto seria de milhar.
 */
export function numeroEmTexto(n: number | null | undefined): string {
  return n === null || n === undefined || !Number.isFinite(n) ? "" : String(n).replace(".", ",");
}

/** O maior valor unitário aceito: acima disto é erro de digitação. */
const VALOR_MAXIMO = 10_000_000;

/** "R$ 1.234,56" → 1234.56, em centavos fechados. Nulo quando não é um valor em reais. */
export function valorEmReais(bruto: string): number | null {
  const n = numeroBr(bruto.replace(/R\$|\s/gi, ""));
  return n === null || n < 0 || n > VALOR_MAXIMO ? null : Math.round(n * 100) / 100;
}

/** Três casas, que é o que a coluna guarda — e tira o -0. */
export function arredondar(n: number): number {
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

/** "10", "2,5" — quantidade para a tela, sem zeros sobrando. */
export function quantidadeLegivel(n: number | string | null | undefined): string {
  const v = typeof n === "string" ? Number(n) : (n ?? 0);
  return arredondar(Number.isFinite(v) ? v : 0).toLocaleString("pt-BR", { maximumFractionDigits: 3 });
}

// ------------------------------------------------------------------ unidade

const UNIDADES: Record<string, string> = {
  UN: "un", UND: "un", UNID: "un", UNIDADE: "un", UNIDADES: "un", U: "un", UNI: "un",
  PC: "un", PCS: "un", PÇ: "un", PÇS: "un", PECA: "un", PECAS: "un", PEÇA: "un", PEÇAS: "un", X: "un",
  M: "m", MT: "m", MTS: "m", MTR: "m", METRO: "m", METROS: "m", ML: "m",
  KG: "kg", QUILO: "kg",
  CX: "cx", CAIXA: "cx", CAIXAS: "cx",
  RL: "rolo", ROLO: "rolo", ROLOS: "rolo",
  KIT: "kit", KITS: "kit", KT: "kit",
  PAR: "par", PARES: "par", PR: "par",
  CJ: "cj", CONJ: "cj", CONJUNTO: "cj", CONJUNTOS: "cj",
  L: "l", LT: "l", LITRO: "l", LITROS: "l",
};

/** A unidade da nota ("UND", "PÇ", "MT") no jeito do estoque ("un", "m"). */
export function normalizarUnidade(bruta: string | null | undefined): string {
  const s = (bruta ?? "").trim().toUpperCase().replace(/[.\s]/g, "");
  if (!s) return "un";
  return UNIDADES[s] ?? UNIDADES[s.normalize("NFD").replace(/[̀-ͯ]/g, "")] ?? s.toLowerCase().slice(0, 10);
}

// ------------------------------------------------------------------ nomes

/** Sem acento, em caixa alta, só letras e números separados por espaço. */
export function normalizarTexto(t: string): string {
  return t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
}

/** A chave do item: impede "Cabo solar 6mm" e "CABO SOLAR 6 MM" virarem dois. */
export function chaveDoNome(nome: string): string {
  return normalizarTexto(nome).replace(/\s+/g, "").slice(0, 200);
}

/** "MODULOS" e "MODULO", "INVERSORES" e "INVERSOR" contam como a mesma palavra. */
function singular(p: string): string {
  if (p.length > 5 && /[RZL]ES$/.test(p)) return p.slice(0, -2);
  if (p.length > 3 && p.endsWith("S") && !/\d/.test(p)) return p.slice(0, -1);
  return p;
}

function palavras(t: string): Set<string> {
  return new Set(normalizarTexto(t).split(" ").filter((p) => p.length >= 2).map(singular));
}

/** As duas descrições falam da mesma coisa? (uma contém a outra, ou 60% das palavras batem) */
export function mesmaDescricao(a: string, b: string): boolean {
  const ca = chaveDoNome(a);
  const cb = chaveDoNome(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  if (Math.min(ca.length, cb.length) >= 8 && (ca.includes(cb) || cb.includes(ca))) return true;
  const pa = palavras(a);
  const pb = palavras(b);
  if (!pa.size || !pb.size) return false;
  let comuns = 0;
  for (const p of pa) if (pb.has(p)) comuns++;
  return comuns / (pa.size + pb.size - comuns) >= 0.6;
}

// ------------------------------------------------------------------ XML da NF-e

function decodificar(t: string): string {
  return t
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, "&")
    .trim();
}

/** O miolo de cada `<tag>…</tag>` (com ou sem prefixo de namespace). */
function blocos(xml: string, tag: string): string[] {
  const re = new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, "g");
  return [...xml.matchAll(re)].map((m) => m[1]);
}

function valor(xml: string, tag: string): string | null {
  const b = blocos(xml, tag)[0];
  return b === undefined ? null : decodificar(b) || null;
}

/** Parece XML de NF-e? (o arquivo pode vir com BOM ou sem o `<?xml`) */
export function ehXmlDeNota(conteudo: Uint8Array | string): boolean {
  const inicio = (typeof conteudo === "string" ? conteudo : Buffer.from(conteudo.subarray(0, 4096)).toString("utf8"))
    .replace(/^﻿/, "")
    .trimStart()
    .slice(0, 4096);
  return inicio.startsWith("<") && /<(?:\w+:)?(?:nfeProc|NFe|infNFe)\b/.test(inicio);
}

export interface ItemDaNota {
  codigo: string | null;
  descricao: string;
  quantidade: number;
  unidade: string;
  valorUnitario: number | null;
  /** `infAdProd`: o texto que a empresa escreve embaixo do item. */
  informacaoAdicional: string | null;
  /** cEAN / cEANTrib, quando o fornecedor informa (e não é "SEM GTIN"). */
  ean?: string | null;
}

export interface NotaLida {
  numero: string | null;
  serie: string | null;
  chaveAcesso: string | null;
  emitidaEm: string | null;
  fornecedor: string | null;
  cnpjFornecedor: string | null;
  valorTotal: number | null;
  itens: ItemDaNota[];
  /** Informações complementares (`infCpl`) e as do fisco (`infAdFisco`). */
  observacao: string | null;
}

/** Lê o XML da NF-e (o `nfeProc` que o fornecedor manda, ou só a `NFe`). Nulo se não for nota. */
export function lerXmlDaNota(xml: string): NotaLida | null {
  const texto = xml.replace(/^﻿/, "");
  const inf = blocos(texto, "infNFe")[0];
  if (!inf) return null;

  const idMatch = texto.match(/<(?:\w+:)?infNFe[^>]*\bId="(?:NFe)?(\d{44})"/);
  const chaveProt = valor(texto, "chNFe");
  const chave = idMatch?.[1] ?? (chaveProt && /^\d{44}$/.test(chaveProt) ? chaveProt : null);

  const ide = blocos(inf, "ide")[0] ?? "";
  const emit = blocos(inf, "emit")[0] ?? "";
  const total = blocos(inf, "ICMSTot")[0] ?? "";
  const infAdic = blocos(inf, "infAdic")[0] ?? "";

  const emissao = valor(ide, "dhEmi") ?? valor(ide, "dEmi");
  const itens: ItemDaNota[] = [];
  for (const det of blocos(inf, "det")) {
    const prod = blocos(det, "prod")[0];
    if (!prod) continue;
    const descricao = valor(prod, "xProd");
    const quantidade = Number(valor(prod, "qCom") ?? valor(prod, "qTrib") ?? "");
    if (!descricao || !Number.isFinite(quantidade)) continue;
    const vUn = Number(valor(prod, "vUnCom") ?? "");
    itens.push({
      codigo: valor(prod, "cProd"),
      descricao,
      quantidade,
      unidade: normalizarUnidade(valor(prod, "uCom") ?? valor(prod, "uTrib")),
      valorUnitario: Number.isFinite(vUn) ? vUn : null,
      informacaoAdicional: valor(det, "infAdProd"),
      ean: eanValido(valor(prod, "cEAN")) ?? eanValido(valor(prod, "cEANTrib")),
    });
  }

  const obs = [valor(infAdic, "infCpl"), valor(infAdic, "infAdFisco")].filter(Boolean).join("\n");
  const vNF = Number(valor(total, "vNF") ?? "");
  return {
    numero: valor(ide, "nNF"),
    serie: valor(ide, "serie"),
    chaveAcesso: chave,
    emitidaEm: emissao && /^\d{4}-\d{2}-\d{2}/.test(emissao) ? emissao.slice(0, 10) : null,
    fornecedor: valor(emit, "xNome"),
    cnpjFornecedor: valor(emit, "CNPJ"),
    valorTotal: Number.isFinite(vNF) ? vNF : null,
    itens,
    observacao: obs || null,
  };
}

// ------------------------------------------------------------------ itens no texto da observação

export interface ItemDoTexto {
  descricao: string;
  quantidade: number;
  unidade: string;
}

const PALAVRA_UNIDADE =
  "x|un|und|unid|unidades?|p[cç]s?|pe[cç]as?|m|mt|mts|metros?|rolos?|rl|kg|cx|caixas?|kits?|par(?:es)?|cj|conj|conjuntos?";

/** "10 X MODULO…", "01 UN - INVERSOR…", "40 M CABO…", "10x Módulo…" */
const QTD_NA_FRENTE = new RegExp(
  `^(\\d+(?:[.,]\\d+)?)\\s*(?:(${PALAVRA_UNIDADE})\\.?(?=[\\s\\-–:])|x(?=\\S))?\\s*(?:[-–:]\\s*)?(.+)$`,
  "i",
);
/** "MODULO JA SOLAR 550W QTD: 10", "INVERSOR … QUANTIDADE 1 UN" */
const QTD_ESCRITA = new RegExp(
  `^(.+?)[\\s,\\-–(]*\\b(?:qtd|qtde|quant|quantidade)\\.?\\s*:?\\s*(\\d+(?:[.,]\\d+)?)\\s*(${PALAVRA_UNIDADE})?\\.?\\)?$`,
  "i",
);
/** "MODULO JA SOLAR 550W - 10 UN", "CABO SOLAR 6MM (40 M)", "STRING BOX x 1" */
const QTD_ATRAS = new RegExp(
  `^(.+?)\\s*(?:[-–(:]\\s*|\\s)(\\d+(?:[.,]\\d+)?)\\s*(${PALAVRA_UNIDADE})\\.?\\)?$`,
  "i",
);
const QTD_COM_X = /^(.+?)\s+x\s*(\d+(?:[.,]\d+)?)$/i;

/** Texto que não é item mesmo começando com número ("1 via", "12.741/2012"…). */
const LIXO = /tributos|lei\s*\d|simples nacional|icms|ipi\b|pis\b|cofins|cfop|nf-?e\b|documento emitido|vendedor|pedido\s*(n|:|\d)|vencimento|boleto|parcela|transportadora|frete|banco|ag[eê]ncia|conta\b|pix\b|chave de acesso|protocolo|^\d+\s*(via|dias?)\b/i;

function itemDoTrecho(trecho: string): ItemDoTexto | null {
  const t = trecho.replace(/^[\s\-–•*·>]+/, "").replace(/[\s.;,]+$/, "").trim();
  if (t.length < 4 || LIXO.test(t)) return null;

  const montar = (desc: string, qtd: string, un?: string): ItemDoTexto | null => {
    const quantidade = numeroBr(qtd);
    const descricao = desc.replace(/^[\s\-–:]+|[\s\-–:,(]+$/g, "").trim();
    if (quantidade === null || quantidade <= 0 || quantidade > 100_000) return null;
    if (descricao.length < 3 || !/[a-z]{2}/i.test(descricao)) return null;
    return { descricao, quantidade, unidade: normalizarUnidade(un && un.toLowerCase() !== "x" ? un : "un") };
  };

  let m = t.match(QTD_ESCRITA);
  if (m) return montar(m[1], m[2], m[3]);
  m = t.match(QTD_NA_FRENTE);
  if (m) {
    // "550W MODULO" não é 550 de nada: o número colado em letra é potência ou bitola.
    const colado = /^\d+(?:[.,]\d+)?[a-z]/i.test(t) && !m[2] && !/^\d+(?:[.,]\d+)?x/i.test(t);
    if (!colado) return montar(m[3], m[1], m[2]);
  }
  m = t.match(QTD_ATRAS);
  if (m) return montar(m[1], m[2], m[3]);
  m = t.match(QTD_COM_X);
  if (m) return montar(m[1], m[2]);
  // "OBS: 10 MODULOS…" — o rótulo antes dos dois-pontos não é item; tenta o resto.
  const depois = t.match(/^[^\d:]{1,40}:\s*(\d.+)$/);
  return depois ? itemDoTrecho(depois[1]) : null;
}

/** Depois do separador vem quantidade e uma palavra de verdade (não só "UN"). */
const VEM_ITEM = "(?=\\d+(?:[.,]\\d+)?[ \\t]*(?:(?:x|un|und|p[cç]s?|mt?|mts|rl|rolos?|cx|kits?|par|cj)\\.?[ \\t]+)?[a-zà-ú]{3,})";

/**
 * Os itens escritos num texto livre — a observação da nota, o `infAdProd`, as
 * linhas que o fornecedor põe embaixo do item. Cada linha, ponto e vírgula,
 * barra vertical ou vírgula seguida de quantidade é um candidato; o que não
 * tem quantidade (aviso de tributo, dados do pedido) fica de fora.
 */
export function itensDoTexto(texto: string | null | undefined): ItemDoTexto[] {
  if (!texto) return [];
  const pedacos = texto
    .replace(/\r/g, "")
    // "COMPOSIÇÃO DO KIT: 10 MODULOS…" — o cabeçalho antes dos dois-pontos não é item.
    .replace(/(?:^|\n|;)\s*[^\n;:]{0,60}\b(?:composi[cç][aã]o|composto|cont[eé]m|itens|segue|kit)\b[^\n;:]{0,40}:\s*/gi, "\n")
    .split(new RegExp(`\\n|;|\\s\\|\\s|•|,\\s+${VEM_ITEM}|\\s+[-–]\\s+${VEM_ITEM}`, "i"));
  const itens: ItemDoTexto[] = [];
  for (const p of pedacos) {
    const item = itemDoTrecho(p);
    if (item) itens.push(item);
  }
  return itens;
}

// ------------------------------------------------------------------ juntar

/** O item da lista é um kit fechado ("KIT GERADOR 5,5 KWP", "SISTEMA FOTOVOLTAICO")? */
export function pareceKit(descricao: string): boolean {
  return /\b(kit|gerador|sistema\s+(fotovoltaico|solar|de\s+gera)|usina|solu[cç][aã]o\s+solar|on\s*grid)\b/i.test(descricao);
}

function linha(
  parcial: Pick<LinhaDaEntrada, "descricao" | "quantidade" | "unidade" | "origem"> & Partial<LinhaDaEntrada>,
): LinhaDaEntrada {
  return {
    codigo: null,
    valorUnitario: null,
    entra: true,
    motivo: null,
    itemId: null,
    modeloId: null,
    ...parcial,
    quantidade: arredondar(parcial.quantidade),
  };
}

/**
 * Junta os itens da lista da nota com os que vieram escritos na observação (e
 * embaixo de cada item).
 *
 * Quando a observação traz componentes, o item da lista que é um kit fechado —
 * ou o único item da nota — vira **resumo do kit** e começa fora do estoque:
 * entrar "1 KIT GERADOR" e os 10 módulos dele contaria o kit duas vezes. Quem
 * confere pode ligar de volta. Item da observação que repete um da lista
 * também começa fora.
 */
export function juntarItensDaNota(itens: ItemDaNota[], observacao: string | null): LinhaDaEntrada[] {
  const escritos: ItemDoTexto[] = [];
  for (const i of itens) escritos.push(...itensDoTexto(i.informacaoAdicional));
  escritos.push(...itensDoTexto(observacao));
  return juntarListaEObservacao(itens, escritos);
}

/**
 * A mesma junção quando os itens da observação já vieram separados (pela
 * IA, na foto ou no PDF). `resumoDoKit` é a leitura dizendo que aquele item
 * da lista é o kit cujos componentes estão no texto.
 */
export function juntarListaEObservacao(
  itens: (Omit<ItemDaNota, "informacaoAdicional"> & { resumoDoKit?: boolean })[],
  escritos: ItemDoTexto[],
): LinhaDaEntrada[] {
  const daObservacao = escritos.map((t) => linha({ ...t, origem: "observacao" }));
  const temComponentes = daObservacao.length > 0;
  const daLista = itens.map((i) => {
    const resumo = temComponentes && (itens.length === 1 || pareceKit(i.descricao) || Boolean(i.resumoDoKit));
    return linha({
      descricao: i.descricao,
      quantidade: i.quantidade,
      unidade: i.unidade,
      codigo: i.codigo,
      valorUnitario: i.valorUnitario,
      ean: i.ean ?? null,
      origem: "lista",
      entra: !resumo,
      motivo: resumo ? "Resumo do kit: os componentes vieram na observação" : null,
    });
  });
  return marcarRepetidos([...daLista, ...daObservacao]);
}

/**
 * Linha que repete outra já marcada para entrar (mesma descrição e mesma
 * quantidade) começa fora. A ordem decide quem fica: a lista da nota, depois a
 * observação, depois o pedido — nota e pedido da mesma compra não dobram o saldo.
 */
export function marcarRepetidos(linhas: LinhaDaEntrada[]): LinhaDaEntrada[] {
  const ficam: LinhaDaEntrada[] = [];
  return linhas.map((l) => {
    if (!l.entra) return l;
    const repete = ficam.some(
      (f) => f.origem !== l.origem && Math.abs(f.quantidade - l.quantidade) < 0.0005 && mesmaDescricao(f.descricao, l.descricao),
    );
    if (repete) {
      const rotulo = l.origem === "pedido" ? "Já está na nota" : "Repete um item da lista";
      return { ...l, entra: false, motivo: rotulo };
    }
    ficam.push(l);
    return l;
  });
}

// ------------------------------------------------------------------ ligar ao estoque e ao catálogo

export interface ItemParaSugestao {
  id: string;
  nome: string;
  codigo: string | null;
  modeloEquipamentoId: string | null;
  ean?: string | null;
}

export interface ModeloParaSugestao {
  id: string;
  fabricante: string;
  modelo: string;
}

/**
 * Qual item do estoque (e qual modelo do catálogo) uma linha da nota é.
 *
 * Pelo código do fornecedor, pelo nome igual, ou pelo modelo do catálogo
 * escrito na descrição ("…GROWATT MIN 5000TL-X…" → o MIN 5000TL-X do catálogo,
 * e o item do estoque ligado a ele). Na dúvida, nada: quem confere escolhe.
 */
export function sugerirItem(
  l: { descricao: string; codigo: string | null; ean?: string | null },
  itens: ItemParaSugestao[],
  modelos: ModeloParaSugestao[],
): { itemId: string | null; modeloId: string | null } {
  const chave = chaveDoNome(l.descricao);
  let modeloId: string | null = null;
  let maior = 0;
  for (const m of modelos) {
    const cm = chaveDoNome(m.modelo);
    if (cm.length >= 4 && chave.includes(cm) && cm.length > maior) {
      modeloId = m.id;
      maior = cm.length;
    }
  }

  const codigo = l.codigo?.trim();
  const porCodigo = codigo ? itens.find((i) => i.codigo?.trim() === codigo) : undefined;
  const porNome = itens.find((i) => chaveDoNome(i.nome) === chave);
  const porModelo = modeloId ? itens.find((i) => i.modeloEquipamentoId === modeloId) : undefined;
  const porEan = l.ean ? itens.find((i) => i.ean && i.ean === l.ean) : undefined;
  const item = porEan ?? porCodigo ?? porNome ?? porModelo ?? parecido(l.descricao, itens) ?? null;
  return { itemId: item?.id ?? null, modeloId: modeloId ?? item?.modeloEquipamentoId ?? null };
}

/**
 * O item do estoque que a descrição da nota descreve com outras palavras
 * ("MODULOS FOTOVOLTAICOS JA SOLAR 550W" → "Módulo JA Solar 550W").
 *
 * Os números têm de bater (550W, 6MM, 5000TL): é o que separa um módulo de
 * 550 de um de 585. E pede 75% das palavras em comum, para "cabo 6mm preto" não
 * cair no "cabo 6mm vermelho". Mais de um candidato empatado: nenhum.
 */
function parecido<T extends { nome: string }>(descricao: string, itens: T[]): T | undefined {
  const pd = palavras(descricao);
  const numeros = (p: Set<string>) => [...p].filter((x) => /\d/.test(x)).sort().join(" ");
  const nd = numeros(pd);
  let melhor: T | undefined;
  let nota = 0;
  let empate = false;
  for (const i of itens) {
    const pi = palavras(i.nome);
    if (numeros(pi) !== nd) continue;
    let comuns = 0;
    for (const x of pd) if (pi.has(x)) comuns++;
    const indice = comuns / (pd.size + pi.size - comuns);
    const contem = Math.min(chaveDoNome(descricao).length, chaveDoNome(i.nome).length) >= 8 &&
      (chaveDoNome(descricao).includes(chaveDoNome(i.nome)) || chaveDoNome(i.nome).includes(chaveDoNome(descricao)));
    const valor = contem ? Math.max(indice, 0.75) : indice;
    if (valor < 0.75) continue;
    if (valor > nota) {
      melhor = i;
      nota = valor;
      empate = false;
    } else if (valor === nota) empate = true;
  }
  return empate ? undefined : melhor;
}

// ------------------------------------------------------------------ baixa da OS

export interface LancamentoDaBaixa {
  itemId: string;
  /** Como vai para o livro: negativo é saída ("os"), positivo é estorno. */
  quantidade: number;
  motivo: "os" | "estorno";
}

/**
 * O que lançar para o estoque bater com o que a OS usou.
 *
 * `usado` é o que está registrado na OS agora (zero se ela foi cancelada);
 * `lancado` é o que o livro já tirou por esta OS. A diferença vira uma saída
 * (usou mais) ou um estorno (corrigiu para menos, tirou o item, cancelou).
 * Rodar de novo sem mudança não lança nada.
 */
export function diferencaDaBaixa(usado: Map<string, number>, lancado: Map<string, number>): LancamentoDaBaixa[] {
  const ids = new Set([...usado.keys(), ...lancado.keys()]);
  const saida: LancamentoDaBaixa[] = [];
  for (const id of [...ids].sort()) {
    const falta = arredondar((usado.get(id) ?? 0) - (lancado.get(id) ?? 0));
    if (Math.abs(falta) < 0.0005) continue;
    saida.push({ itemId: id, quantidade: -falta, motivo: falta > 0 ? "os" : "estorno" });
  }
  return saida;
}

/** O saldo é a soma do livro. */
export function saldoDe(movimentos: { quantidade: number | string }[]): number {
  return arredondar(movimentos.reduce((s, m) => s + Number(m.quantidade), 0));
}

export type SituacaoDoSaldo = "negativo" | "zerado" | "baixo" | "ok";

export function situacaoDoSaldo(saldo: number, minimo: number | null): SituacaoDoSaldo {
  if (saldo < 0) return "negativo";
  if (saldo === 0) return "zerado";
  if (minimo !== null && saldo < minimo) return "baixo";
  return "ok";
}

/** Quantidade que veio da tela ou do app: positiva, até 100 mil, três casas. Nulo se não servir. */
export function quantidadeValida(bruta: unknown): number | null {
  const n = typeof bruta === "number" ? bruta : numeroBr(String(bruta ?? ""));
  if (n === null || !Number.isFinite(n) || n <= 0 || n > 100_000) return null;
  const r = arredondar(n);
  return r > 0 ? r : null;
}

// ------------------------------------------------------------------ código de barras

/**
 * O EAN/GTIN válido (8, 12, 13 ou 14 dígitos, com o dígito verificador certo),
 * só os números. Nulo para "SEM GTIN", vazio ou dígito errado — um código lido
 * torto não pode virar a chave de um item.
 */
export function eanValido(bruto: string | null | undefined): string | null {
  const d = (bruto ?? "").replace(/\D/g, "");
  if (![8, 12, 13, 14].includes(d.length) || /^0+$/.test(d)) return null;
  const corpo = d.slice(0, -1).split("").map(Number).reverse();
  const soma = corpo.reduce((s, n, i) => s + n * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (soma % 10)) % 10 === Number(d[d.length - 1]) ? d : null;
}

/**
 * O código lido pelo leitor (ou digitado) acha qual item? Pelo EAN, pelo
 * código do fornecedor ou pelo nome exato. Nulo se não achar ou se achar mais
 * de um.
 */
export function itemPeloCodigo<T extends { ean?: string | null; codigo: string | null; nome: string }>(
  lido: string,
  itens: T[],
): T | null {
  const t = lido.trim();
  if (!t) return null;
  const ean = eanValido(t);
  const achados = itens.filter(
    (i) => (ean && i.ean === ean) || (i.codigo && i.codigo.trim().toUpperCase() === t.toUpperCase()) || chaveDoNome(i.nome) === chaveDoNome(t),
  );
  return achados.length === 1 ? achados[0] : null;
}

// ------------------------------------------------------------------ planilha

export type ColunaDaPlanilha = "nome" | "quantidade" | "unidade" | "custo" | "codigo" | "ean";

/** Os nomes de coluna que cada campo costuma ter nas planilhas de estoque. */
const CABECALHOS: Record<ColunaDaPlanilha, RegExp> = {
  nome: /^(nome|descri[cç][aã]o|produto|item|material|mercadoria|equipamento)/,
  quantidade: /^(qtd|qtde|quant|quantidade|estoque|saldo|em estoque|disponivel|disponível)/,
  unidade: /^(un|und|unid|unidade|medida|u\.? ?m\.?)$/,
  custo: /^(custo|pre[cç]o|valor|vl|vlr|pre[cç]o de custo|custo unit|valor unit)/,
  codigo: /^(c[oó]d|codigo|código|sku|refer[eê]ncia|ref)/,
  ean: /^(ean|gtin|c[oó]d(igo)?( de)? ?barras|barras)/,
};

function cabecalho(t: string): ColunaDaPlanilha | null {
  const s = t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[:*.]/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return null;
  // A ordem importa: "código de barras" é EAN antes de ser código.
  for (const campo of ["ean", "nome", "quantidade", "unidade", "custo", "codigo"] as ColunaDaPlanilha[]) {
    if (CABECALHOS[campo].test(s)) return campo;
  }
  return null;
}

export interface PlanilhaLida {
  colunas: Partial<Record<ColunaDaPlanilha, number>>;
  linhas: LinhaDaEntrada[];
  /** Linhas com nome e sem quantidade legível (ficam de fora, para conferir). */
  ignoradas: number;
}

/**
 * A planilha de estoque que a loja já usa (XLSX ou CSV, como linhas de texto)
 * vira linhas de entrada. A linha de títulos é achada sozinha entre as 15
 * primeiras (a que reconhece nome e quantidade); as colunas, pelos nomes de
 * costume. Nula se não achar pelo menos o nome do item.
 */
export function lerPlanilha(tabela: string[][]): PlanilhaLida | null {
  let titulos = -1;
  let colunas: Partial<Record<ColunaDaPlanilha, number>> = {};
  for (let r = 0; r < Math.min(15, tabela.length); r++) {
    const achadas: Partial<Record<ColunaDaPlanilha, number>> = {};
    tabela[r].forEach((c, i) => {
      const campo = cabecalho(String(c ?? ""));
      if (campo && achadas[campo] === undefined) achadas[campo] = i;
    });
    if (achadas.nome !== undefined && Object.keys(achadas).length >= 2) {
      titulos = r;
      colunas = achadas;
      break;
    }
  }
  if (titulos < 0 || colunas.nome === undefined) return null;

  const linhas: LinhaDaEntrada[] = [];
  let ignoradas = 0;
  for (const bruta of tabela.slice(titulos + 1)) {
    const pega = (c: ColunaDaPlanilha) => (colunas[c] === undefined ? "" : String(bruta[colunas[c]!] ?? "").trim());
    const nome = pega("nome").replace(/\s+/g, " ");
    if (!nome || /^(total|subtotal)\b/i.test(nome)) continue;
    const qtd = colunas.quantidade === undefined ? 0 : numeroBr(pega("quantidade").replace(/[^\d.,-]/g, ""));
    if (qtd === null || qtd < 0) {
      ignoradas++;
      continue;
    }
    const custo = numeroBr(pega("custo").replace(/[^\d.,-]/g, ""));
    linhas.push(
      linha({
        descricao: nome.slice(0, 300),
        quantidade: qtd,
        unidade: normalizarUnidade(pega("unidade")),
        codigo: pega("codigo") || null,
        valorUnitario: custo !== null && custo >= 0 ? custo : null,
        ean: eanValido(pega("ean")),
        origem: "planilha",
      }),
    );
  }
  return { colunas, linhas, ignoradas };
}

/** CSV com vírgula, ponto e vírgula ou tabulação (o Excel em português usa ";"), com aspas. */
export function lerCsv(texto: string): string[][] {
  const t = texto.replace(/^\uFEFF/, "");
  const primeira = t.split(/\r?\n/, 1)[0] ?? "";
  const sep = [";", "\t", ","].map((c) => [c, primeira.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const linhas: string[][] = [];
  let campo = "";
  let linhaAtual: string[] = [];
  let aspas = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (aspas) {
      if (c === '"' && t[i + 1] === '"') {
        campo += '"';
        i++;
      } else if (c === '"') aspas = false;
      else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === sep) {
      linhaAtual.push(campo);
      campo = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      linhaAtual.push(campo);
      linhas.push(linhaAtual);
      linhaAtual = [];
      campo = "";
    } else campo += c;
  }
  if (campo || linhaAtual.length) {
    linhaAtual.push(campo);
    linhas.push(linhaAtual);
  }
  return linhas.filter((l) => l.some((c) => c.trim()));
}

/**
 * Várias NF-e de uma vez (as compras antigas, do contador ou da SEFAZ): uma
 * linha por produto, juntando o que se repete entre as notas (mesmo EAN, mesmo
 * código ou mesmo nome). Serve para cadastrar os itens com código e custo
 * (o último); a quantidade real sai da contagem.
 */
export function juntarVariasNotas(notas: NotaLida[]): LinhaDaEntrada[] {
  const saida: LinhaDaEntrada[] = [];
  const ordenadas = [...notas].sort((a, b) => (a.emitidaEm ?? "").localeCompare(b.emitidaEm ?? ""));
  for (const n of ordenadas) {
    for (const l of juntarItensDaNota(n.itens, n.observacao)) {
      if (!l.entra) continue;
      const igual = saida.find(
        (x) => (l.ean && x.ean === l.ean) || (l.codigo && x.codigo === l.codigo && mesmaDescricao(x.descricao, l.descricao)) || chaveDoNome(x.descricao) === chaveDoNome(l.descricao),
      );
      if (igual) {
        igual.quantidade = arredondar(igual.quantidade + l.quantidade);
        if (l.valorUnitario !== null) igual.valorUnitario = l.valorUnitario;
        igual.ean ??= l.ean ?? null;
      } else saida.push({ ...l, origem: "lista" });
    }
  }
  return saida;
}

// ------------------------------------------------------------------ saída avulsa

export const MOTIVOS_SAIDA = {
  venda: { rotulo: "Venda no balcão", exigeCliente: true },
  obra: { rotulo: "Obra / projeto", exigeCliente: true },
  garantia: { rotulo: "Garantia ou troca", exigeCliente: false },
  perda: { rotulo: "Avaria ou perda", exigeCliente: false },
  interno: { rotulo: "Uso interno", exigeCliente: false },
  outro: { rotulo: "Outro", exigeCliente: false },
} as const;

export type MotivoSaida = keyof typeof MOTIVOS_SAIDA;

export function ehMotivoSaida(m: unknown): m is MotivoSaida {
  return typeof m === "string" && m in MOTIVOS_SAIDA;
}

// ------------------------------------------------------------------ contagem

/** Diferença maior que esta entre contar e enviar é relógio errado, e não atraso. */
const CONTAGEM_MAIS_VELHA = 30 * 24 * 3_600_000;

/**
 * Quando o item foi contado, no relógio do servidor. Quem conta manda a hora do
 * aparelho ao contar e ao enviar, e só a diferença entre as duas vale: um celular
 * com a hora errada não estraga o saldo. Sem as duas, vale a hora em que chegou.
 */
export function momentoDaContagem(contadoEm: unknown, enviadoEm: unknown, agora: Date): Date {
  const ms = (t: unknown) => (typeof t === "string" ? Date.parse(t) : NaN);
  const atraso = ms(enviadoEm) - ms(contadoEm);
  return atraso > 0 && atraso <= CONTAGEM_MAIS_VELHA ? new Date(agora.getTime() - atraso) : agora;
}

/** Um lançamento do livro que pode ser mais novo que a contagem. */
export interface MovimentoRecente {
  itemId: string;
  quantidade: number;
  criadoEm: Date;
  /** Acerto para um número contado: outra contagem, ou o ajuste na ficha do item. */
  acerto: boolean;
  /** A OS que usou o material, e quando o atendimento dela começou. */
  osId: string | null;
  osIniciadaEm: Date | null;
}

/**
 * O que aconteceu com cada item depois de contado. A contagem das 14h que só chega
 * às 18h não pode apagar a nota que entrou às 16h.
 *
 * - `mexeu`: quanto entrou ou saiu. O material da OS que já estava em atendimento
 *   na hora da contagem não conta, porque tinha saído da loja antes: quem contou já
 *   não o viu na prateleira. O que essa OS devolveu depois conta.
 * - `recontados`: os itens que alguém contou mais tarde. Vale o número mais novo.
 */
export function mexeuDepoisDeContar(
  momentos: Map<string, Date>,
  movimentos: MovimentoRecente[],
): { mexeu: Map<string, number>; recontados: Set<string> } {
  const mexeu = new Map<string, number>();
  const recontados = new Set<string>();
  const comEquipe = new Map<string, { itemId: string; total: number }>();
  const somar = (itemId: string, q: number) => mexeu.set(itemId, arredondar((mexeu.get(itemId) ?? 0) + q));
  for (const m of movimentos) {
    const contadoEm = momentos.get(m.itemId);
    if (!contadoEm || m.criadoEm <= contadoEm) continue;
    if (m.acerto) {
      recontados.add(m.itemId);
    } else if (m.osId && m.osIniciadaEm && m.osIniciadaEm <= contadoEm) {
      const chave = `${m.osId} ${m.itemId}`;
      comEquipe.set(chave, { itemId: m.itemId, total: (comEquipe.get(chave)?.total ?? 0) + m.quantidade });
    } else {
      somar(m.itemId, m.quantidade);
    }
  }
  for (const { itemId, total } of comEquipe.values()) if (total > 0) somar(itemId, total);
  return { mexeu, recontados };
}

/**
 * O que lançar para o saldo de cada item contado virar o número contado, mais o
 * que mexeu depois. Item não contado não entra (contar a loja aos poucos não zera
 * o resto).
 */
export function ajustesDaContagem(
  contados: Map<string, number>,
  saldos: Map<string, number>,
  depois: Map<string, number> = new Map(),
): { itemId: string; diferenca: number }[] {
  const saida: { itemId: string; diferenca: number }[] = [];
  for (const [itemId, contado] of contados) {
    const diferenca = arredondar(arredondar(contado) + (depois.get(itemId) ?? 0) - (saldos.get(itemId) ?? 0));
    if (Math.abs(diferenca) >= 0.0005) saida.push({ itemId, diferenca });
  }
  return saida;
}

/** "2 un de Microinversor e 8 m de Cabo 6 mm"; passando de três, "e mais 2". */
export function materiaisEmTexto(linhas: { nome: string; unidade: string; quantidade: number }[], cabem = 3): string {
  const textos = linhas.map((l) => `${quantidadeLegivel(l.quantidade)} ${l.unidade} de ${l.nome}`);
  if (textos.length > cabem) return `${textos.slice(0, cabem).join(", ")} e mais ${textos.length - cabem}`;
  return textos.length < 2 ? textos.join("") : `${textos.slice(0, -1).join(", ")} e ${textos[textos.length - 1]}`;
}

// ------------------------------------------------------------------ previsto da OS

export interface PrevistoDoKit {
  descricao: string;
  quantidade: number;
  unidade: string;
  itemId: string | null;
}

/**
 * O material previsto de uma instalação, do kit do projeto: o inversor e os
 * módulos do catálogo (com as quantidades do projeto) e o que mais estiver
 * escrito em "Equipamentos" com quantidade ("4 conectores MC4"). Cada linha
 * aponta para o item do estoque quando dá para saber qual é; o que só repete
 * o inversor ou o módulo fica de fora.
 */
export function previstoDoKit(
  kit: {
    inversor: { id: string; fabricante: string; modelo: string } | null;
    inversorQtd: number | null;
    modulo: { id: string; fabricante: string; modelo: string } | null;
    moduloQtd: number | null;
    equipamentos: string | null;
  },
  itens: ItemParaSugestao[],
): PrevistoDoKit[] {
  const saida: PrevistoDoKit[] = [];
  const modelos = [kit.inversor, kit.modulo].filter((m): m is NonNullable<typeof m> => Boolean(m));
  for (const [m, qtd] of [
    [kit.inversor, kit.inversorQtd],
    [kit.modulo, kit.moduloQtd],
  ] as const) {
    if (!m) continue;
    const nome = `${m.fabricante.trim()} ${m.modelo.trim()}`;
    const item = itens.find((i) => i.modeloEquipamentoId === m.id) ?? null;
    const sugerido = item ? null : sugerirItem({ descricao: nome, codigo: null }, itens, []);
    saida.push({ descricao: item?.nome ?? nome, quantidade: qtd && qtd > 0 ? qtd : 1, unidade: "un", itemId: item?.id ?? sugerido?.itemId ?? null });
  }
  for (const t of itensDoTexto(kit.equipamentos?.replace(/\s\/\s/g, "; "))) {
    const chave = chaveDoNome(t.descricao);
    if (modelos.some((m) => chave.includes(chaveDoNome(m.modelo)))) continue;
    // O que só repete o inversor ou o módulo que o catálogo já deu.
    if (kit.inversor && /\b(micro)?inversor/i.test(t.descricao)) continue;
    if (kit.modulo && /\b(m[oó]dulo|placa|painel)/i.test(t.descricao)) continue;
    const { itemId } = sugerirItem({ descricao: t.descricao, codigo: null }, itens, []);
    if (itemId && saida.some((x) => x.itemId === itemId)) continue;
    saida.push({ descricao: itemId ? itens.find((i) => i.id === itemId)!.nome : t.descricao, quantidade: t.quantidade, unidade: t.unidade, itemId });
  }
  return saida;
}

/**
 * As contas dos relatórios do estoque, sem banco: o saldo numa data (e dia a
 * dia), o consumo por OS e por técnico, o que vai faltar para as OS abertas e
 * o que está fora do padrão.
 *
 * O saldo de qualquer data sai do livro de movimentos, que nunca se apaga:
 * saldo no fim do dia = soma do que foi lançado até ali. Por isso um relatório
 * de um dia passado sai sempre igual, e não precisa de foto diária guardada.
 * "Dia" é o de Sergipe (`os/relogio.ts`), e vale a hora do lançamento.
 */

import { relogioDe } from "@/os/relogio";

import { arredondar, chaveDoNome } from "./regras";

// ------------------------------------------------------------------ dias

/** "2026-12-23", ou nulo se não for uma data de verdade. */
export function diaValido(s: string | null | undefined): string | null {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s || s < "2000-01-01" || s > "2100-12-31" ? null : s;
}

/** O dia de Sergipe de um instante. */
export function diaDe(instante: Date): string {
  return relogioDe(instante).toISOString().slice(0, 10);
}

export function somarDias(dia: string, n: number): string {
  const d = new Date(`${dia}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** O instante da meia-noite de Sergipe que abre o dia. */
export function inicioDoDia(dia: string): Date {
  const utc = new Date(`${dia}T00:00:00Z`).getTime();
  const desvio = relogioDe(new Date(utc)).getTime() - utc;
  return new Date(utc - desvio);
}

/** "23/12/2026". */
export function diaBr(dia: string): string {
  return `${dia.slice(8, 10)}/${dia.slice(5, 7)}/${dia.slice(0, 4)}`;
}

/**
 * O período pedido na tela. Sem data nenhuma, os últimos `dias` até hoje; só
 * com o fim e `dias` = 1, aquele dia; invertido, desvira.
 */
export function periodoDe(de: string | null | undefined, ate: string | null | undefined, hoje: string, dias = 1): { de: string; ate: string } {
  const fim = diaValido(ate) ?? hoje;
  const inicio = diaValido(de) ?? somarDias(fim, 1 - dias);
  return inicio <= fim ? { de: inicio, ate: fim } : { de: fim, ate: inicio };
}

// ------------------------------------------------------------------ posição numa data

export type ClasseDoMovimento = "entrada" | "saida" | "ajuste";

/**
 * Em que coluna o movimento entra. O estorno volta para a coluna do que ele
 * desfaz (a saída estornada diminui o "saiu"), e a carga inicial é ajuste.
 */
export function classeDoMovimento(m: {
  motivo: string;
  ordemServicoId: string | null;
  saidaId: string | null;
  daCargaInicial: boolean;
}): ClasseDoMovimento {
  if (m.motivo === "ajuste" || m.daCargaInicial) return "ajuste";
  if (m.motivo === "os" || m.motivo === "saida" || m.ordemServicoId || m.saidaId) return "saida";
  return "entrada";
}

export interface ItemDoRelatorio {
  id: string;
  nome: string;
  codigo: string | null;
  unidade: string;
  custo: number | null;
  minimo: number | null;
  ativo: boolean;
  criadoEm: Date;
}

export interface MovimentoDoRelatorio {
  itemId: string;
  quantidade: number;
  classe: ClasseDoMovimento;
  criadoEm: Date;
}

export interface Somas {
  entrou: number;
  /** Positivo quando saiu. */
  saiu: number;
  ajuste: number;
}

function somar(s: Somas, m: MovimentoDoRelatorio): void {
  if (m.classe === "entrada") s.entrou = arredondar(s.entrou + m.quantidade);
  else if (m.classe === "saida") s.saiu = arredondar(s.saiu - m.quantidade);
  else s.ajuste = arredondar(s.ajuste + m.quantidade);
}

export interface LinhaDaPosicao extends Somas {
  item: ItemDoRelatorio;
  /** Saldo ao abrir o primeiro dia. */
  anterior: number;
  /** Saldo ao fechar o último dia. */
  final: number;
  /** O saldo vezes o último custo do item, em centavos fechados; nulo sem custo no cadastro. */
  valor: number | null;
}

export function montarPosicao(
  itens: ItemDoRelatorio[],
  anteriores: Map<string, number>,
  movimentos: MovimentoDoRelatorio[],
  ate: string,
): LinhaDaPosicao[] {
  const somas = new Map<string, Somas>();
  for (const m of movimentos) {
    const s = somas.get(m.itemId) ?? { entrou: 0, saiu: 0, ajuste: 0 };
    somar(s, m);
    somas.set(m.itemId, s);
  }
  const fim = inicioDoDia(somarDias(ate, 1));
  const linhas: LinhaDaPosicao[] = [];
  for (const item of itens) {
    const s = somas.get(item.id);
    const anterior = arredondar(anteriores.get(item.id) ?? 0);
    const { entrou, saiu, ajuste } = s ?? { entrou: 0, saiu: 0, ajuste: 0 };
    const final = arredondar(anterior + entrou - saiu + ajuste);
    // Sem movimento nem saldo: fica de fora o que foi criado depois do período ou saiu da lista.
    if (!s && anterior === 0 && (!item.ativo || item.criadoEm >= fim)) continue;
    linhas.push({ item, anterior, entrou, saiu, ajuste, final, valor: item.custo === null ? null : Math.round(final * item.custo * 100) / 100 });
  }
  return linhas.sort((a, b) => a.item.nome.localeCompare(b.item.nome, "pt-BR"));
}

/**
 * O valor dos produtos: a soma da coluna do total, e quantos itens têm saldo mas
 * ficaram fora da soma por não terem valor no cadastro.
 */
export function valorDosProdutos(linhas: LinhaDaPosicao[]): { total: number; semValor: number } {
  return {
    total: Math.round(linhas.reduce((t, l) => t + (l.valor ?? 0), 0) * 100) / 100,
    semValor: linhas.filter((l) => l.valor === null && l.final !== 0).length,
  };
}

export function mexeu(l: Somas): boolean {
  return l.entrou !== 0 || l.saiu !== 0 || l.ajuste !== 0;
}

export interface FiltroDaPosicao {
  /** Um item só (id); vazio = todos. */
  item: string | null;
  q: string;
  soMexeu: boolean;
}

/** O filtro da tela e do PDF, o mesmo nos dois. */
export function filtrarPosicao(linhas: LinhaDaPosicao[], f: FiltroDaPosicao): LinhaDaPosicao[] {
  const busca = chaveDoNome(f.q);
  return linhas.filter(
    (l) =>
      (!f.item || l.item.id === f.item) &&
      (!f.soMexeu || mexeu(l)) &&
      (!busca || chaveDoNome(l.item.nome).includes(busca) || Boolean(l.item.codigo && chaveDoNome(l.item.codigo).includes(busca))),
  );
}

export interface DiaDoItem extends Somas {
  dia: string;
  saldo: number;
}

/** O saldo de um item dia a dia. Período longo mostra só os dias com movimento (e as pontas). */
export function diaADia(anterior: number, movimentos: MovimentoDoRelatorio[], de: string, ate: string): DiaDoItem[] {
  const porDia = new Map<string, Somas>();
  for (const m of movimentos) {
    const dia = diaDe(m.criadoEm);
    const s = porDia.get(dia) ?? { entrou: 0, saiu: 0, ajuste: 0 };
    somar(s, m);
    porDia.set(dia, s);
  }
  const dias: string[] = [];
  if (somarDias(de, 62) >= ate) for (let d = de; d <= ate; d = somarDias(d, 1)) dias.push(d);
  else dias.push(...[...new Set([de, ...porDia.keys(), ate])].filter((d) => d >= de && d <= ate).sort());
  let saldo = anterior;
  return dias.map((dia) => {
    const s = porDia.get(dia) ?? { entrou: 0, saiu: 0, ajuste: 0 };
    saldo = arredondar(saldo + s.entrou - s.saiu + s.ajuste);
    return { dia, ...s, saldo };
  });
}

// ------------------------------------------------------------------ consumo por OS e por técnico

export interface ItemComCusto {
  id: string;
  nome: string;
  unidade: string;
  custo: number | null;
}

export interface OsDoConsumo {
  id: string;
  numero: number;
  tipo: string;
  status: string;
  tecnicoId: string | null;
  tecnico: string | null;
  cliente: string | null;
  /** Quantos módulos tem a instalação, para comparar obras de tamanhos diferentes. */
  modulos: number | null;
  /** Dia do último registro de material. */
  dia: string;
}

export interface MaterialNaOs {
  osId: string;
  itemId: string;
  quantidade: number;
}

export interface LinhaDoConsumo {
  item: ItemComCusto;
  usado: number;
  /** Nulo quando o item não estava previsto. */
  previsto: number | null;
}

export interface ConsumoDaOs {
  os: OsDoConsumo;
  linhas: LinhaDoConsumo[];
  custoUsado: number;
  /**
   * Usado menos previsto, em reais, só nos itens que estavam no previsto (cabo
   * fora do kit não é desperdício) e só com a OS concluída. Nulo sem previsto.
   */
  diferenca: number | null;
  semCusto: number;
}

function somarPorOs(linhas: MaterialNaOs[]): Map<string, Map<string, number>> {
  const mapa = new Map<string, Map<string, number>>();
  for (const l of linhas) {
    const daOs = mapa.get(l.osId) ?? new Map<string, number>();
    daOs.set(l.itemId, arredondar((daOs.get(l.itemId) ?? 0) + l.quantidade));
    mapa.set(l.osId, daOs);
  }
  return mapa;
}

export function consumoPorOs(ordens: OsDoConsumo[], usados: MaterialNaOs[], previstos: MaterialNaOs[], itens: ItemComCusto[]): ConsumoDaOs[] {
  const porId = new Map(itens.map((i) => [i.id, i]));
  const usado = somarPorOs(usados);
  const previsto = somarPorOs(previstos);
  return ordens
    .filter((os) => os.status !== "cancelada" && usado.has(os.id))
    .map((os) => {
      const u = usado.get(os.id)!;
      const p = previsto.get(os.id);
      const linhas: LinhaDoConsumo[] = [];
      let custoUsado = 0;
      let diferenca = 0;
      let semCusto = 0;
      for (const itemId of new Set([...u.keys(), ...(p?.keys() ?? [])])) {
        const item = porId.get(itemId);
        if (!item) continue;
        const q = u.get(itemId) ?? 0;
        const prev = p?.get(itemId) ?? null;
        linhas.push({ item, usado: q, previsto: prev });
        if (item.custo === null) semCusto++;
        else {
          custoUsado += q * item.custo;
          if (prev !== null) diferenca += (q - prev) * item.custo;
        }
      }
      linhas.sort((a, b) => a.item.nome.localeCompare(b.item.nome, "pt-BR"));
      return { os, linhas, custoUsado, diferenca: p && os.status === "concluida" ? diferenca : null, semCusto };
    })
    .sort((a, b) => b.os.numero - a.os.numero);
}

export interface ConsumoDoTecnico {
  tecnicoId: string | null;
  tecnico: string;
  ordens: number;
  custoUsado: number;
  custoPorOs: number;
  diferenca: number;
}

export function consumoPorTecnico(consumos: ConsumoDaOs[]): ConsumoDoTecnico[] {
  const mapa = new Map<string, ConsumoDoTecnico>();
  for (const c of consumos) {
    const chave = c.os.tecnicoId ?? "";
    const t = mapa.get(chave) ?? { tecnicoId: c.os.tecnicoId, tecnico: c.os.tecnico ?? "Sem técnico", ordens: 0, custoUsado: 0, custoPorOs: 0, diferenca: 0 };
    t.ordens++;
    t.custoUsado += c.custoUsado;
    t.diferenca += c.diferenca ?? 0;
    mapa.set(chave, t);
  }
  return [...mapa.values()].map((t) => ({ ...t, custoPorOs: t.custoUsado / t.ordens })).sort((a, b) => b.custoUsado - a.custoUsado);
}

// ------------------------------------------------------------------ previsão pelas OS abertas

export function mediana(valores: number[]): number {
  const v = [...valores].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length === 0 ? 0 : v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Quantas OS do mesmo tipo é preciso ter no histórico para estimar. */
export const MINIMO_PARA_ESTIMAR = 3;

/**
 * O que um tipo de OS sem kit (manutenção, limpeza…) costuma levar: o item que
 * aparece em pelo menos metade das OS daquele tipo, na quantidade do meio.
 */
export function usoTipico(historico: { tipo: string; osId: string; itemId: string; quantidade: number }[]): Map<string, Map<string, number>> {
  const ordens = new Map<string, Set<string>>();
  const valores = new Map<string, Map<string, number[]>>();
  for (const h of historico) {
    const osDoTipo = ordens.get(h.tipo) ?? new Set<string>();
    ordens.set(h.tipo, osDoTipo.add(h.osId));
    const doTipo = valores.get(h.tipo) ?? new Map<string, number[]>();
    valores.set(h.tipo, doTipo);
    const doItem = doTipo.get(h.itemId) ?? [];
    doItem.push(h.quantidade);
    doTipo.set(h.itemId, doItem);
  }
  const tipico = new Map<string, Map<string, number>>();
  for (const [tipo, doTipo] of valores) {
    const n = ordens.get(tipo)!.size;
    if (n < MINIMO_PARA_ESTIMAR) continue;
    const itens = new Map<string, number>();
    for (const [itemId, v] of doTipo) if (v.length * 2 >= n) itens.set(itemId, arredondar(mediana(v)));
    if (itens.size) tipico.set(tipo, itens);
  }
  return tipico;
}

export interface Demanda {
  itemId: string;
  quantidade: number;
  /** O dia marcado da OS; nulo quando ainda não tem data. */
  dia: string | null;
  osId: string;
  numero: number;
  /** previsto = kit da instalação; estimado = o que o tipo de OS costuma levar. */
  base: "previsto" | "estimado";
}

export interface LinhaDaPrevisao {
  item: ItemComCusto & { minimo: number | null };
  saldo: number;
  demanda: number;
  estimado: number;
  /** Saldo depois de atender as OS abertas. */
  sobra: number;
  /** Dia da primeira OS que o saldo não cobre. */
  faltaEm: string | null;
  comprar: number;
  /** Último dia para pedir, contando o prazo de entrega. */
  pedirAte: string | null;
  ordens: number[];
  custoDaCompra: number | null;
}

/** Dias que o fornecedor leva para entregar, quando a tela não diz outro. */
export const PRAZO_DO_FORNECEDOR = 7;

/** Quem leva primeiro. OS atrasada conta como de hoje; sem data, vai para o fim da fila. */
function emFila(demandas: Demanda[], hoje: string): Demanda[] {
  return demandas
    .map((d) => ({ ...d, dia: d.dia !== null && d.dia < hoje ? hoje : d.dia }))
    .sort((a, b) => (a.dia ?? "9999").localeCompare(b.dia ?? "9999"));
}

/** Uma OS marcada que o estoque não cobre, e o que falta para ela (`relatorios.ts`). */
export interface OsSemMaterial {
  id: string;
  numero: number;
  cliente: string;
  dia: string | null;
  falta: { itemId: string; nome: string; unidade: string; precisa: number; quantidade: number }[];
}

/** O que uma OS pede de um item, e quanto disso o estoque não tem. */
export interface FaltaNaOs {
  itemId: string;
  precisa: number;
  falta: number;
}

/**
 * Que OS fica sem material. O saldo atende na ordem das datas: a de amanhã leva
 * primeiro, e quem fica sem é a do fim da fila, e não todas.
 *
 * Só conta o previsto. O que um tipo de OS costuma levar é estimativa, boa para
 * comprar, mas não para dizer que uma visita não pode acontecer.
 */
export function faltaPorOs(saldos: Map<string, number>, demandas: Demanda[], hoje: string): Map<string, FaltaNaOs[]> {
  const resta = new Map(saldos);
  const saida = new Map<string, FaltaNaOs[]>();
  for (const d of emFila(demandas.filter((x) => x.base === "previsto"), hoje)) {
    const tem = Math.max(0, resta.get(d.itemId) ?? 0);
    resta.set(d.itemId, arredondar(tem - d.quantidade));
    const falta = arredondar(d.quantidade - tem);
    if (falta > 0) saida.set(d.osId, [...(saida.get(d.osId) ?? []), { itemId: d.itemId, precisa: d.quantidade, falta }]);
  }
  return saida;
}

export function preverFalta(
  itens: (ItemComCusto & { minimo: number | null })[],
  saldos: Map<string, number>,
  demandas: Demanda[],
  hoje: string,
  prazoDias: number,
): LinhaDaPrevisao[] {
  const porItem = new Map<string, Demanda[]>();
  for (const d of demandas) porItem.set(d.itemId, [...(porItem.get(d.itemId) ?? []), d]);
  const linhas: LinhaDaPrevisao[] = [];
  for (const item of itens) {
    const fila = emFila(porItem.get(item.id) ?? [], hoje);
    const saldo = arredondar(saldos.get(item.id) ?? 0);
    const minimo = item.minimo ?? 0;
    const demanda = arredondar(fila.reduce((t, d) => t + d.quantidade, 0));
    const comprar = arredondar(Math.max(0, demanda + minimo - saldo));
    if (demanda === 0 && comprar === 0) continue;
    let resta = saldo;
    let faltaEm: string | null = saldo < 0 ? hoje : null;
    // O dia em que a compra passa a fazer falta: abaixo do mínimo já conta.
    let apertaEm: string | null = saldo < minimo || saldo < 0 ? hoje : null;
    for (const d of fila) {
      resta = arredondar(resta - d.quantidade);
      if (resta < 0) faltaEm ??= d.dia;
      if (resta < minimo || resta < 0) apertaEm ??= d.dia;
    }
    const antes = apertaEm ? somarDias(apertaEm, -prazoDias) : null;
    linhas.push({
      item,
      saldo,
      demanda,
      estimado: arredondar(fila.filter((d) => d.base === "estimado").reduce((t, d) => t + d.quantidade, 0)),
      sobra: arredondar(saldo - demanda),
      faltaEm,
      comprar,
      pedirAte: comprar > 0 && antes ? (antes < hoje ? hoje : antes) : null,
      ordens: [...new Set(fila.map((d) => d.numero))],
      custoDaCompra: item.custo === null || comprar === 0 ? null : comprar * item.custo,
    });
  }
  return linhas.sort(
    (a, b) =>
      Number(b.comprar > 0) - Number(a.comprar > 0) ||
      (a.pedirAte ?? "9999").localeCompare(b.pedirAte ?? "9999") ||
      a.item.nome.localeCompare(b.item.nome, "pt-BR"),
  );
}

// ------------------------------------------------------------------ fora do padrão

/** Quantas OS com o item é preciso para haver um padrão. */
export const AMOSTRA_MINIMA = 5;
/** Quanto acima do costume vira alerta. */
const FOLGA = 1.5;
/** Quanto acima do kit vira alerta. */
const FOLGA_DO_KIT = 1.1;
/** Técnico: quanto acima do padrão, na média, e com quantas OS e linhas. */
const TECNICO_ACIMA = 1.2;
const TECNICO_ORDENS = 3;
const TECNICO_LINHAS = 5;

export interface OsForaDoPadrao {
  os: OsDoConsumo;
  item: ItemComCusto;
  usado: number;
  esperado: number;
  razao: "acima_do_kit" | "acima_do_costume";
  custoDoExcesso: number | null;
}

export interface TecnicoDestoando {
  tecnico: string;
  ordens: number;
  /** 1,3 = 30% acima do padrão, na média das linhas. */
  indice: number;
}

/**
 * Compara cada OS concluída com o padrão. Instalação se compara por módulo (40
 * m de cabo em 8 placas não é o mesmo que em 20); os outros tipos, pela
 * quantidade. O padrão é a mediana de todo o histórico.
 */
export function foraDoPadrao(
  consumos: ConsumoDaOs[],
  de: string,
  ate: string,
): { ordens: OsForaDoPadrao[]; tecnicos: TecnicoDestoando[]; comPadrao: number } {
  const escala = (os: OsDoConsumo) => (os.tipo === "instalacao" && os.modulos && os.modulos > 0 ? os.modulos : null);
  const chave = (os: OsDoConsumo, itemId: string) => `${os.tipo}|${itemId}|${escala(os) ? "modulo" : "os"}`;
  const concluidas = consumos.filter((c) => c.os.status === "concluida");
  const amostras = new Map<string, number[]>();
  for (const c of concluidas) {
    for (const l of c.linhas) {
      if (l.usado <= 0) continue;
      const k = chave(c.os, l.item.id);
      amostras.set(k, [...(amostras.get(k) ?? []), l.usado / (escala(c.os) ?? 1)]);
    }
  }
  const padrao = new Map<string, number>();
  for (const [k, v] of amostras) if (v.length >= AMOSTRA_MINIMA) padrao.set(k, mediana(v));

  const ordens: OsForaDoPadrao[] = [];
  const porTecnico = new Map<string, { tecnico: string; ordens: Set<string>; razoes: number[] }>();
  for (const c of concluidas) {
    if (c.os.dia < de || c.os.dia > ate) continue;
    for (const l of c.linhas) {
      if (l.usado <= 0) continue;
      const base = padrao.get(chave(c.os, l.item.id));
      const costume = base === undefined ? null : base * (escala(c.os) ?? 1);
      if (costume && c.os.tecnicoId) {
        const t = porTecnico.get(c.os.tecnicoId) ?? { tecnico: c.os.tecnico ?? "Sem nome", ordens: new Set<string>(), razoes: [] };
        t.ordens.add(c.os.id);
        // Teto de 3×: uma linha digitada errada não decide a média sozinha.
        t.razoes.push(Math.min(3, l.usado / costume));
        porTecnico.set(c.os.tecnicoId, t);
      }
      // O kit manda quando o item estava nele; senão, o costume.
      const esperado = l.previsto ?? costume;
      if (esperado === null || esperado <= 0) continue;
      const folga = l.previsto !== null ? FOLGA_DO_KIT : FOLGA;
      if (l.usado > esperado * folga && l.usado - esperado >= 1) {
        ordens.push({
          os: c.os,
          item: l.item,
          usado: l.usado,
          esperado: arredondar(esperado),
          razao: l.previsto !== null ? "acima_do_kit" : "acima_do_costume",
          custoDoExcesso: l.item.custo === null ? null : (l.usado - esperado) * l.item.custo,
        });
      }
    }
  }
  const tecnicos = [...porTecnico.values()]
    .filter((t) => t.ordens.size >= TECNICO_ORDENS && t.razoes.length >= TECNICO_LINHAS)
    .map((t) => ({ tecnico: t.tecnico, ordens: t.ordens.size, indice: t.razoes.reduce((s, r) => s + r, 0) / t.razoes.length }))
    .filter((t) => t.indice >= TECNICO_ACIMA)
    .sort((a, b) => b.indice - a.indice);
  ordens.sort((a, b) => (b.custoDoExcesso ?? 0) - (a.custoDoExcesso ?? 0) || b.os.numero - a.os.numero);
  return { ordens, tecnicos, comPadrao: padrao.size };
}

export interface Perda {
  itemId: string;
  quantidade: number;
  /** saida = lançada como avaria ou perda; contagem = faltou na prateleira. */
  origem: "saida" | "contagem";
  criadoEm: Date;
}

export interface MaterialComPerda {
  item: ItemComCusto;
  vezes: number;
  quantidade: number;
  lancadas: number;
  contagens: number;
  valor: number | null;
  ultima: Date;
}

export function perdasPorMaterial(perdas: Perda[], itens: ItemComCusto[]): MaterialComPerda[] {
  const porId = new Map(itens.map((i) => [i.id, i]));
  const mapa = new Map<string, MaterialComPerda>();
  for (const p of perdas) {
    const item = porId.get(p.itemId);
    if (!item) continue;
    const m = mapa.get(p.itemId) ?? { item, vezes: 0, quantidade: 0, lancadas: 0, contagens: 0, valor: null, ultima: p.criadoEm };
    m.vezes++;
    m.quantidade = arredondar(m.quantidade + p.quantidade);
    if (p.origem === "saida") m.lancadas++;
    else m.contagens++;
    m.valor = item.custo === null ? null : m.quantidade * item.custo;
    if (p.criadoEm > m.ultima) m.ultima = p.criadoEm;
    mapa.set(p.itemId, m);
  }
  return [...mapa.values()].sort((a, b) => b.vezes - a.vezes || (b.valor ?? 0) - (a.valor ?? 0));
}

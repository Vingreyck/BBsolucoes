/**
 * Os relatórios do estoque no banco: busca o que `analise.ts` precisa. Só lê —
 * nada aqui mexe em saldo, OS ou item.
 */

import { and, asc, eq, gte, inArray, isNull, lt, notInArray, sql } from "drizzle-orm";

import { db, schema } from "@/db";
import { numeroOs } from "@/os/tipos";

import {
  classeDoMovimento,
  consumoPorOs,
  diaADia,
  diaDe,
  faltaPorOs,
  inicioDoDia,
  montarPosicao,
  somarDias,
  usoTipico,
  type ConsumoDaOs,
  type Demanda,
  type ItemDoRelatorio,
  type MaterialNaOs,
  type OsDoConsumo,
  type OsSemMaterial,
  type Perda,
} from "./analise";
import { arredondar, MOTIVOS_SAIDA, previstoDoKit, type MotivoSaida } from "./regras";

export async function itensDoRelatorio(empresaId: string): Promise<(ItemDoRelatorio & { modeloEquipamentoId: string | null; ean: string | null })[]> {
  const itens = await db.query.itemEstoque.findMany({
    where: eq(schema.itemEstoque.empresaId, empresaId),
    orderBy: asc(schema.itemEstoque.nome),
  });
  return itens.map((i) => ({
    id: i.id,
    nome: i.nome,
    codigo: i.codigo,
    unidade: i.unidade,
    ativo: i.ativo,
    criadoEm: i.criadoEm,
    modeloEquipamentoId: i.modeloEquipamentoId,
    ean: i.ean,
    custo: i.custo === null ? null : Number(i.custo),
    minimo: i.minimo === null ? null : Number(i.minimo),
  }));
}

/** O saldo de cada item no instante: a soma do que foi lançado antes dele. */
async function saldosAntes(empresaId: string, instante: Date | null): Promise<Map<string, number>> {
  const linhas = await db
    .select({ itemId: schema.movimentoEstoque.itemId, s: sql<string>`sum(${schema.movimentoEstoque.quantidade})` })
    .from(schema.movimentoEstoque)
    .where(and(eq(schema.movimentoEstoque.empresaId, empresaId), instante ? lt(schema.movimentoEstoque.criadoEm, instante) : undefined))
    .groupBy(schema.movimentoEstoque.itemId);
  return new Map(linhas.map((l) => [l.itemId, arredondar(Number(l.s))]));
}

async function movimentosDoPeriodo(empresaId: string, de: string, ate: string) {
  const linhas = await db.query.movimentoEstoque.findMany({
    where: and(
      eq(schema.movimentoEstoque.empresaId, empresaId),
      gte(schema.movimentoEstoque.criadoEm, inicioDoDia(de)),
      lt(schema.movimentoEstoque.criadoEm, inicioDoDia(somarDias(ate, 1))),
    ),
    with: {
      usuario: { columns: { nome: true } },
      ordemServico: { columns: { numero: true } },
      entrada: { columns: { numero: true, fornecedor: true, modo: true } },
      saida: { columns: { motivo: true } },
      cliente: { columns: { nome: true } },
    },
    orderBy: asc(schema.movimentoEstoque.criadoEm),
  });
  return linhas.map((m) => {
    const daCargaInicial = m.entrada?.modo === "define";
    const saida = m.saida ? (MOTIVOS_SAIDA[m.saida.motivo as MotivoSaida]?.rotulo ?? m.saida.motivo) : null;
    const origem = m.ordemServico
      ? `OS ${numeroOs(m.ordemServico.numero)}`
      : saida
        ? saida
        : m.contagemId
          ? "Contagem"
          : m.entrada
            ? daCargaInicial
              ? "Carga inicial"
              : [m.entrada.numero ? `Nota ${m.entrada.numero}` : "Entrada à mão", m.entrada.fornecedor].filter(Boolean).join(" · ")
            : "Ajuste";
    return {
      itemId: m.itemId,
      quantidade: Number(m.quantidade),
      classe: classeDoMovimento({ motivo: m.motivo, ordemServicoId: m.ordemServicoId, saidaId: m.saidaId, daCargaInicial }),
      criadoEm: m.criadoEm,
      oQue: m.motivo === "estorno" ? `Estorno · ${origem}` : origem,
      para: m.cliente?.nome ?? null,
      quem: m.usuario?.nome ?? null,
    };
  });
}

/** O estoque num período: saldo antes, o que entrou e saiu, saldo no fim, e os movimentos. */
export async function relatorioDeSaldo(empresaId: string, de: string, ate: string) {
  const [itens, anteriores, movimentos] = await Promise.all([
    itensDoRelatorio(empresaId),
    saldosAntes(empresaId, inicioDoDia(de)),
    movimentosDoPeriodo(empresaId, de, ate),
  ]);
  const linhas = montarPosicao(itens, anteriores, movimentos, ate);
  /** O dia a dia de um item só. */
  const porDia = (itemId: string) =>
    diaADia(
      anteriores.get(itemId) ?? 0,
      movimentos.filter((m) => m.itemId === itemId),
      de,
      ate,
    );
  return { itens, linhas, movimentos, porDia };
}

export type MovimentoListado = Awaited<ReturnType<typeof relatorioDeSaldo>>["movimentos"][number];

// ------------------------------------------------------------------ consumo por OS

/** Todo o material usado em OS, com o previsto de cada uma. */
export async function consumoDasOs(empresaId: string): Promise<{ consumos: ConsumoDaOs[]; itens: ItemDoRelatorio[] }> {
  const [itens, usados] = await Promise.all([
    itensDoRelatorio(empresaId),
    db
      .select({
        osId: schema.osMaterial.ordemServicoId,
        itemId: schema.osMaterial.itemId,
        quantidade: schema.osMaterial.quantidade,
        em: schema.osMaterial.registradoEm,
      })
      .from(schema.osMaterial)
      .where(eq(schema.osMaterial.empresaId, empresaId)),
  ]);
  const ultimo = new Map<string, Date>();
  for (const u of usados) if (!ultimo.has(u.osId) || u.em > ultimo.get(u.osId)!) ultimo.set(u.osId, u.em);
  const ids = [...ultimo.keys()];
  if (!ids.length) return { consumos: [], itens };

  const [ordens, previstos] = await Promise.all([
    db.query.ordemServico.findMany({
      where: and(eq(schema.ordemServico.empresaId, empresaId), inArray(schema.ordemServico.id, ids)),
      columns: { id: true, numero: true, tipo: true, status: true, responsavelId: true },
      with: {
        responsavel: { columns: { nome: true } },
        cliente: { columns: { nome: true } },
        projeto: { columns: { moduloQtd: true } },
      },
    }),
    db
      .select({
        osId: schema.osMaterialPrevisto.ordemServicoId,
        itemId: schema.osMaterialPrevisto.itemId,
        quantidade: schema.osMaterialPrevisto.quantidade,
      })
      .from(schema.osMaterialPrevisto)
      .where(and(eq(schema.osMaterialPrevisto.empresaId, empresaId), inArray(schema.osMaterialPrevisto.ordemServicoId, ids))),
  ]);
  const doConsumo: OsDoConsumo[] = ordens.map((o) => ({
    id: o.id,
    numero: o.numero,
    tipo: o.tipo,
    status: o.status,
    tecnicoId: o.responsavelId,
    tecnico: o.responsavel?.nome ?? null,
    cliente: o.cliente?.nome ?? null,
    modulos: o.projeto?.moduloQtd ?? null,
    dia: diaDe(ultimo.get(o.id)!),
  }));
  const numeros = (l: { osId: string; itemId: string | null; quantidade: string }[]): MaterialNaOs[] =>
    l.flatMap((x) => (x.itemId ? [{ osId: x.osId, itemId: x.itemId, quantidade: Number(x.quantidade) }] : []));
  return { consumos: consumoPorOs(doConsumo, numeros(usados), numeros(previstos), itens), itens };
}

// ------------------------------------------------------------------ previsão pelas OS abertas

export interface OsSemPrevisao {
  numero: number;
  tipo: string;
  dia: string | null;
}

export interface PrevistoForaDoEstoque {
  numero: number;
  dia: string | null;
  descricao: string;
  quantidade: number;
  unidade: string;
}

/**
 * O que as OS abertas vão pedir do estoque. Instalação: o kit (o previsto da
 * OS, ou calculado agora do projeto), menos o que já foi registrado. Outros
 * tipos: o que aquele tipo de OS costuma levar, pelo histórico (a parte pesada:
 * `estimar: false` fica só com o previsto).
 */
export async function demandaDasOsAbertas(empresaId: string, { estimar = true }: { estimar?: boolean } = {}) {
  const [itens, abertas, { consumos }] = await Promise.all([
    itensDoRelatorio(empresaId),
    db.query.ordemServico.findMany({
      where: and(eq(schema.ordemServico.empresaId, empresaId), notInArray(schema.ordemServico.status, ["concluida", "cancelada"])),
      columns: { id: true, numero: true, tipo: true, status: true, agendadaPara: true },
      with: {
        cliente: { columns: { nome: true } },
        projeto: { columns: { inversorModeloId: true, inversorQtd: true, moduloModeloId: true, moduloQtd: true, equipamentos: true } },
      },
      orderBy: asc(schema.ordemServico.agendadaPara),
    }),
    estimar ? consumoDasOs(empresaId) : { consumos: [] },
  ]);
  const tipico = usoTipico(
    consumos
      .filter((c) => c.os.status === "concluida" && c.os.tipo !== "instalacao")
      .flatMap((c) => c.linhas.filter((l) => l.usado > 0).map((l) => ({ tipo: c.os.tipo, osId: c.os.id, itemId: l.item.id, quantidade: l.usado }))),
  );
  const ids = abertas.map((o) => o.id);
  const [previstos, usados, modelos] = await Promise.all([
    ids.length
      ? db.query.osMaterialPrevisto.findMany({
          where: and(eq(schema.osMaterialPrevisto.empresaId, empresaId), inArray(schema.osMaterialPrevisto.ordemServicoId, ids)),
          orderBy: asc(schema.osMaterialPrevisto.ordem),
        })
      : Promise.resolve([]),
    ids.length
      ? db.query.osMaterial.findMany({
          where: and(eq(schema.osMaterial.empresaId, empresaId), inArray(schema.osMaterial.ordemServicoId, ids)),
          columns: { ordemServicoId: true, itemId: true, quantidade: true },
        })
      : Promise.resolve([]),
    db.query.modeloEquipamento.findMany({
      where: eq(schema.modeloEquipamento.empresaId, empresaId),
      columns: { id: true, fabricante: true, modelo: true },
    }),
  ]);
  const ativos = itens.filter((i) => i.ativo);

  const demandas: Demanda[] = [];
  const semPrevisao: OsSemPrevisao[] = [];
  const foraDoEstoque: PrevistoForaDoEstoque[] = [];
  for (const os of abertas) {
    const dia = os.agendadaPara ? os.agendadaPara.toISOString().slice(0, 10) : null;
    let linhas: { itemId: string | null; descricao: string; quantidade: number; unidade: string }[] = previstos
      .filter((p) => p.ordemServicoId === os.id)
      .map((p) => ({ itemId: p.itemId, descricao: p.descricao, quantidade: Number(p.quantidade), unidade: p.unidade }));
    let base: Demanda["base"] = "previsto";
    if (!linhas.length && os.tipo === "instalacao" && os.projeto) {
      // OS aberta antes do previsto existir, ou o kit escolhido depois.
      linhas = previstoDoKit(
        {
          inversor: modelos.find((m) => m.id === os.projeto!.inversorModeloId) ?? null,
          inversorQtd: os.projeto.inversorQtd,
          modulo: modelos.find((m) => m.id === os.projeto!.moduloModeloId) ?? null,
          moduloQtd: os.projeto.moduloQtd,
          equipamentos: os.projeto.equipamentos,
        },
        ativos,
      );
    }
    if (!linhas.length && os.tipo !== "instalacao") {
      base = "estimado";
      linhas = [...(tipico.get(os.tipo) ?? [])].map(([itemId, quantidade]) => ({ itemId, descricao: "", quantidade, unidade: "" }));
    }
    if (!linhas.length) {
      semPrevisao.push({ numero: os.numero, tipo: os.tipo, dia });
      continue;
    }
    // O que já foi registrado nesta OS já saiu do saldo: não conta de novo.
    const jaUsado = new Map<string, number>();
    for (const u of usados) if (u.ordemServicoId === os.id) jaUsado.set(u.itemId, (jaUsado.get(u.itemId) ?? 0) + Number(u.quantidade));
    for (const l of linhas) {
      if (!l.itemId) {
        foraDoEstoque.push({ numero: os.numero, dia, descricao: l.descricao, quantidade: l.quantidade, unidade: l.unidade });
        continue;
      }
      const abate = Math.min(l.quantidade, jaUsado.get(l.itemId) ?? 0);
      jaUsado.set(l.itemId, (jaUsado.get(l.itemId) ?? 0) - abate);
      const falta = arredondar(l.quantidade - abate);
      if (falta > 0) demandas.push({ itemId: l.itemId, quantidade: falta, dia, osId: os.id, numero: os.numero, base });
    }
  }
  const saldos = await saldosAntes(empresaId, null);
  return { itens: ativos, saldos, demandas, semPrevisao, foraDoEstoque, abertas: abertas.length, ordens: abertas };
}

const EM_CAMPO = new Set<string>(["em_deslocamento", "em_andamento"]);

/**
 * As OS que o estoque não cobre, a mais próxima primeiro. A que já está em campo
 * não aparece, porque o material dela já saiu; mas leva a parte dela do saldo.
 */
export async function osSemMaterial(empresaId: string, hoje = diaDe(new Date())): Promise<OsSemMaterial[]> {
  const d = await demandaDasOsAbertas(empresaId, { estimar: false });
  const faltas = faltaPorOs(d.saldos, d.demandas, hoje);
  const itens = new Map(d.itens.map((i) => [i.id, i]));
  return d.ordens
    .filter((o) => faltas.has(o.id) && !EM_CAMPO.has(o.status))
    .map((o) => ({
      id: o.id,
      numero: o.numero,
      cliente: o.cliente.nome,
      dia: o.agendadaPara ? o.agendadaPara.toISOString().slice(0, 10) : null,
      falta: faltas.get(o.id)!.map((f) => ({
        itemId: f.itemId,
        nome: itens.get(f.itemId)?.nome ?? "item",
        unidade: itens.get(f.itemId)?.unidade ?? "un",
        precisa: f.precisa,
        quantidade: f.falta,
      })),
    }))
    .sort((a, b) => (a.dia ?? "9999").localeCompare(b.dia ?? "9999") || a.numero - b.numero);
}

/**
 * O que está com as equipes agora: o previsto das OS em atendimento que ninguém
 * registrou ainda. Está no saldo, mas não está na prateleira.
 */
export async function materialComEquipes(empresaId: string): Promise<{ porItem: Map<string, number>; ordens: number[] }> {
  const d = await demandaDasOsAbertas(empresaId, { estimar: false });
  const emCampo = new Set(d.ordens.filter((o) => EM_CAMPO.has(o.status)).map((o) => o.id));
  const porItem = new Map<string, number>();
  const ordens = new Set<number>();
  for (const x of d.demandas) {
    if (!emCampo.has(x.osId)) continue;
    porItem.set(x.itemId, arredondar((porItem.get(x.itemId) ?? 0) + x.quantidade));
    ordens.add(x.numero);
  }
  return { porItem, ordens: [...ordens].sort((a, b) => a - b) };
}

// ------------------------------------------------------------------ perdas

/** Avarias e perdas lançadas, e o que faltou em contagem, no período. */
export async function perdasNoPeriodo(empresaId: string, de: string, ate: string): Promise<Perda[]> {
  const noPeriodo = and(
    eq(schema.movimentoEstoque.empresaId, empresaId),
    gte(schema.movimentoEstoque.criadoEm, inicioDoDia(de)),
    lt(schema.movimentoEstoque.criadoEm, inicioDoDia(somarDias(ate, 1))),
  );
  const campos = {
    itemId: schema.movimentoEstoque.itemId,
    quantidade: schema.movimentoEstoque.quantidade,
    criadoEm: schema.movimentoEstoque.criadoEm,
  };
  const [saidas, ajustes] = await Promise.all([
    db
      .select(campos)
      .from(schema.movimentoEstoque)
      .innerJoin(schema.saidaEstoque, eq(schema.saidaEstoque.id, schema.movimentoEstoque.saidaId))
      .where(
        and(
          noPeriodo,
          eq(schema.movimentoEstoque.motivo, "saida"),
          eq(schema.saidaEstoque.motivo, "perda"),
          eq(schema.saidaEstoque.situacao, "lancada"),
        ),
      ),
    // Ajuste para menos que não veio de planilha de carga: faltou na prateleira.
    db
      .select(campos)
      .from(schema.movimentoEstoque)
      .where(
        and(
          noPeriodo,
          eq(schema.movimentoEstoque.motivo, "ajuste"),
          isNull(schema.movimentoEstoque.entradaId),
          lt(schema.movimentoEstoque.quantidade, "0"),
        ),
      ),
  ]);
  const perda = (origem: Perda["origem"]) => (m: { itemId: string; quantidade: string; criadoEm: Date }) => ({
    itemId: m.itemId,
    quantidade: Math.abs(Number(m.quantidade)),
    origem,
    criadoEm: m.criadoEm,
  });
  return [...saidas.map(perda("saida")), ...ajustes.map(perda("contagem"))];
}

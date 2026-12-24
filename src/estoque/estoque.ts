import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";

import { db, schema } from "@/db";
import type { LinhaDaEntrada, ModoDaEntrada } from "@/db/schema/estoque";
import { driveConfigurado, enviarArquivo, garantirPasta, moverParaLixeira } from "@/documentos/drive";
import { limparNome } from "@/documentos/pastas";
import { formatarInstante } from "@/os/relogio";

import {
  ajustesDaContagem,
  arredondar,
  chaveDoNome,
  eanValido,
  mexeuDepoisDeContar,
  momentoDaContagem,
  MOTIVOS_SAIDA,
  normalizarUnidade,
  numeroBr,
  quantidadeLegivel,
  quantidadeValida,
  type MotivoSaida,
} from "./regras";

/**
 * O estoque no banco: itens com saldo, entradas por nota ou pedido, ajuste de
 * contagem. A baixa pela OS fica em `baixa.ts`.
 *
 * Um depósito só; o saldo pode ficar negativo (a tela marca em vermelho).
 */

type Transacao = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** O número que veio do app (já número) ou da tela (texto digitado). */
function numeroSolto(v: unknown): number | null {
  return typeof v === "number" ? numeroBr(v) : numeroBr(String(v ?? ""));
}

/** Quem vê e lança o estoque. O papel "estoque" existe desde o começo esperando esta tela. */
const PAPEIS_ESTOQUE = new Set(["adm", "estoque", "engenheiro"]);

export function podeVerEstoque(papel: string): boolean {
  return PAPEIS_ESTOQUE.has(papel);
}

export class ErroEstoque extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroEstoque";
  }
}

export interface QuemLanca {
  id: string;
  empresaId: string;
}

// ------------------------------------------------------------------ itens e saldo

/** Cada item com o saldo (soma do livro) e o último movimento. */
export async function itensComSaldo(empresaId: string) {
  const linhas = await db
    .select({
      id: schema.itemEstoque.id,
      nome: schema.itemEstoque.nome,
      codigo: schema.itemEstoque.codigo,
      unidade: schema.itemEstoque.unidade,
      minimo: schema.itemEstoque.minimo,
      ativo: schema.itemEstoque.ativo,
      modeloEquipamentoId: schema.itemEstoque.modeloEquipamentoId,
      ean: schema.itemEstoque.ean,
      custo: schema.itemEstoque.custo,
      saldo: sql<string>`coalesce(sum(${schema.movimentoEstoque.quantidade}), 0)`,
      ultimo: sql<Date | null>`max(${schema.movimentoEstoque.criadoEm})`,
    })
    .from(schema.itemEstoque)
    .leftJoin(schema.movimentoEstoque, eq(schema.movimentoEstoque.itemId, schema.itemEstoque.id))
    .where(eq(schema.itemEstoque.empresaId, empresaId))
    .groupBy(schema.itemEstoque.id)
    .orderBy(asc(schema.itemEstoque.nome));
  return linhas.map((l) => ({
    ...l,
    saldo: arredondar(Number(l.saldo)),
    minimo: l.minimo === null ? null : Number(l.minimo),
    custo: l.custo === null ? null : Number(l.custo),
    ultimo: l.ultimo ? new Date(l.ultimo) : null,
  }));
}

export type ItemComSaldo = Awaited<ReturnType<typeof itensComSaldo>>[number];

/** O item com este nome (pela chave), criado se ainda não existir. */
export async function garantirItem(
  tx: Transacao,
  empresaId: string,
  dados: {
    nome: string;
    unidade?: string | null;
    codigo?: string | null;
    modeloId?: string | null;
    ean?: string | null;
    custo?: number | null;
  },
): Promise<string> {
  const ean = eanValido(dados.ean);
  // O código de barras acha o item antes do nome: a mesma peça com outro texto na nota.
  if (ean) {
    const porEan = await tx.query.itemEstoque.findFirst({
      where: and(eq(schema.itemEstoque.empresaId, empresaId), eq(schema.itemEstoque.ean, ean)),
      columns: { id: true },
    });
    if (porEan) {
      if (dados.custo !== undefined && dados.custo !== null && dados.custo >= 0) {
        await tx.update(schema.itemEstoque).set({ custo: String(dados.custo), ativo: true }).where(eq(schema.itemEstoque.id, porEan.id));
      }
      return porEan.id;
    }
  }
  const nome = dados.nome.trim().replace(/\s+/g, " ").slice(0, 200);
  const chave = chaveDoNome(nome);
  if (!chave) throw new ErroEstoque("O item precisa de um nome.");
  let modeloId: string | null = null;
  if (dados.modeloId) {
    const m = await tx.query.modeloEquipamento.findFirst({
      where: and(eq(schema.modeloEquipamento.id, dados.modeloId), eq(schema.modeloEquipamento.empresaId, empresaId)),
      columns: { id: true },
    });
    modeloId = m?.id ?? null;
  }
  await tx
    .insert(schema.itemEstoque)
    .values({
      empresaId,
      nome,
      chave,
      unidade: normalizarUnidade(dados.unidade),
      codigo: dados.codigo?.trim().slice(0, 60) || null,
      modeloEquipamentoId: modeloId,
      ean,
      custo: dados.custo !== undefined && dados.custo !== null && dados.custo >= 0 ? String(dados.custo) : null,
    })
    .onConflictDoNothing({ target: [schema.itemEstoque.empresaId, schema.itemEstoque.chave] });
  const item = await tx.query.itemEstoque.findFirst({
    where: and(eq(schema.itemEstoque.empresaId, empresaId), eq(schema.itemEstoque.chave, chave)),
    columns: { id: true, ativo: true, codigo: true, modeloEquipamentoId: true, ean: true },
  });
  if (!item) throw new ErroEstoque("Não deu para criar o item.");
  // Item que já existia volta à lista, e ganha o código e o modelo se não tinha.
  const completar: Partial<typeof schema.itemEstoque.$inferInsert> = {};
  if (!item.ativo) completar.ativo = true;
  if (!item.codigo && dados.codigo?.trim()) completar.codigo = dados.codigo.trim().slice(0, 60);
  if (!item.modeloEquipamentoId && modeloId) completar.modeloEquipamentoId = modeloId;
  if (!item.ean && ean) completar.ean = ean;
  // O custo da nota mais recente vale.
  if (dados.custo !== undefined && dados.custo !== null && dados.custo >= 0) completar.custo = String(dados.custo);
  if (Object.keys(completar).length) await tx.update(schema.itemEstoque).set(completar).where(eq(schema.itemEstoque.id, item.id));
  return item.id;
}

async function itemDaEmpresa(tx: Transacao, empresaId: string, itemId: string) {
  return tx.query.itemEstoque.findFirst({
    where: and(eq(schema.itemEstoque.id, itemId), eq(schema.itemEstoque.empresaId, empresaId)),
    columns: { id: true },
  });
}

/** Contei na prateleira: o saldo passa a ser este, e a diferença vira um ajuste no livro. */
export async function ajustarSaldo(quem: QuemLanca, itemId: string, contado: number, observacao: string): Promise<number> {
  if (!Number.isFinite(contado) || contado < 0 || contado > 1_000_000) throw new ErroEstoque("Diga quanto tem na prateleira (zero ou mais).");
  return db.transaction(async (tx) => {
    // Trava o item: dois ajustes juntos não calculam a diferença do mesmo saldo.
    const [item] = await tx
      .select({ id: schema.itemEstoque.id })
      .from(schema.itemEstoque)
      .where(and(eq(schema.itemEstoque.id, itemId), eq(schema.itemEstoque.empresaId, quem.empresaId)))
      .for("update");
    if (!item) throw new ErroEstoque("Item não encontrado.");
    const [{ saldo }] = await tx
      .select({ saldo: sql<string>`coalesce(sum(${schema.movimentoEstoque.quantidade}), 0)` })
      .from(schema.movimentoEstoque)
      .where(eq(schema.movimentoEstoque.itemId, item.id));
    const diferenca = arredondar(arredondar(contado) - Number(saldo));
    if (diferenca === 0) return 0;
    await tx.insert(schema.movimentoEstoque).values({
      empresaId: quem.empresaId,
      itemId: item.id,
      quantidade: String(diferenca),
      motivo: "ajuste",
      observacao: observacao.trim().slice(0, 300) || "Contagem na prateleira",
      usuarioId: quem.id,
      origem: "web",
    });
    return diferenca;
  });
}

export async function salvarItem(
  quem: QuemLanca,
  itemId: string,
  dados: {
    nome?: string;
    unidade?: string;
    minimo?: number | null;
    modeloId?: string | null;
    ativo?: boolean;
    ean?: string | null;
    custo?: number | null;
  },
): Promise<void> {
  await db.transaction(async (tx) => {
    const item = await itemDaEmpresa(tx, quem.empresaId, itemId);
    if (!item) throw new ErroEstoque("Item não encontrado.");
    const campos: Partial<typeof schema.itemEstoque.$inferInsert> = {};
    if (dados.nome !== undefined) {
      const nome = dados.nome.trim().replace(/\s+/g, " ").slice(0, 200);
      if (!chaveDoNome(nome)) throw new ErroEstoque("O item precisa de um nome.");
      const chave = chaveDoNome(nome);
      const outro = await tx.query.itemEstoque.findFirst({
        where: and(eq(schema.itemEstoque.empresaId, quem.empresaId), eq(schema.itemEstoque.chave, chave)),
        columns: { id: true },
      });
      if (outro && outro.id !== item.id) throw new ErroEstoque(`Já existe um item chamado "${nome}".`);
      campos.nome = nome;
      campos.chave = chave;
    }
    if (dados.unidade !== undefined) campos.unidade = normalizarUnidade(dados.unidade);
    if (dados.minimo !== undefined) campos.minimo = dados.minimo === null ? null : String(arredondar(dados.minimo));
    if (dados.ativo !== undefined) campos.ativo = dados.ativo;
    if (dados.custo !== undefined) campos.custo = dados.custo === null ? null : String(dados.custo);
    if (dados.ean !== undefined) {
      if (!dados.ean?.trim()) campos.ean = null;
      else {
        const ean = eanValido(dados.ean);
        if (!ean) throw new ErroEstoque("O código de barras não é um EAN válido (8, 12, 13 ou 14 dígitos).");
        const outro = await tx.query.itemEstoque.findFirst({
          where: and(eq(schema.itemEstoque.empresaId, quem.empresaId), eq(schema.itemEstoque.ean, ean)),
          columns: { id: true, nome: true },
        });
        if (outro && outro.id !== item.id) throw new ErroEstoque(`Esse código de barras já é de "${outro.nome}".`);
        campos.ean = ean;
      }
    }
    if (dados.modeloId !== undefined) {
      if (dados.modeloId) {
        const m = await tx.query.modeloEquipamento.findFirst({
          where: and(eq(schema.modeloEquipamento.id, dados.modeloId), eq(schema.modeloEquipamento.empresaId, quem.empresaId)),
          columns: { id: true },
        });
        if (!m) throw new ErroEstoque("Modelo do catálogo não encontrado.");
      }
      campos.modeloEquipamentoId = dados.modeloId || null;
    }
    if (Object.keys(campos).length) await tx.update(schema.itemEstoque).set(campos).where(eq(schema.itemEstoque.id, item.id));
  });
}

/** O valor unitário de vários itens de uma vez. Nulo apaga o valor. Devolve quantos itens mudaram. */
export async function salvarValores(quem: QuemLanca, valores: { itemId: string; custo: number | null }[]): Promise<number> {
  const validos = valores
    .filter((v) => /^[0-9a-f-]{36}$/i.test(v.itemId))
    // Sempre na mesma ordem: duas pessoas salvando juntas não travam uma à outra.
    .sort((a, b) => a.itemId.localeCompare(b.itemId));
  if (!validos.length) return 0;
  return db.transaction(async (tx) => {
    let mudaram = 0;
    for (const v of validos) {
      const r = await tx
        .update(schema.itemEstoque)
        .set({ custo: v.custo === null ? null : String(v.custo) })
        .where(and(eq(schema.itemEstoque.id, v.itemId), eq(schema.itemEstoque.empresaId, quem.empresaId)))
        .returning({ id: schema.itemEstoque.id });
      mudaram += r.length;
    }
    return mudaram;
  });
}

// ------------------------------------------------------------------ entradas

const PASTA_ESTOQUE = "ESTOQUE - NOTAS E PEDIDOS";

/** Guarda o arquivo da entrada no Drive (pasta do ano). Sem Drive, só a ficha. */
export async function guardarArquivo(
  empresaId: string,
  entradaId: string,
  papel: "nota" | "pedido",
  conteudo: Uint8Array,
  tipo: { mime: string; extensao: string },
  rotulo: string,
): Promise<{ guardado: boolean }> {
  let driveId: string | null = null;
  let driveLink: string | null = null;
  const nome = `${papel === "nota" ? "NOTA" : "PEDIDO"} - ${limparNome(rotulo).toUpperCase().slice(0, 120)}${tipo.extensao}`;
  const raiz = process.env.GOOGLE_DRIVE_RAIZ;
  if (driveConfigurado() && raiz) {
    const pasta = await garantirPasta(PASTA_ESTOQUE, raiz);
    const doAno = await garantirPasta(String(new Date().getFullYear()), pasta);
    const enviado = await enviarArquivo({ nome, mimeType: tipo.mime, pastaId: doAno, conteudo });
    driveId = enviado.id;
    driveLink = enviado.webViewLink ?? `https://drive.google.com/file/d/${enviado.id}/view`;
  }
  await db.insert(schema.entradaEstoqueArquivo).values({
    empresaId,
    entradaId,
    papel,
    nome,
    mime: tipo.mime,
    tamanho: conteudo.byteLength,
    driveId,
    driveLink,
  });
  return { guardado: Boolean(driveId) };
}

export async function entradaDaEmpresa(empresaId: string, entradaId: string) {
  return db.query.entradaEstoque.findFirst({
    where: and(eq(schema.entradaEstoque.id, entradaId), eq(schema.entradaEstoque.empresaId, empresaId)),
    with: {
      arquivos: { orderBy: asc(schema.entradaEstoqueArquivo.criadoEm) },
      criador: { columns: { nome: true } },
    },
  });
}

export async function listarEntradas(empresaId: string) {
  return db.query.entradaEstoque.findMany({
    where: eq(schema.entradaEstoque.empresaId, empresaId),
    with: {
      arquivos: { columns: { id: true, papel: true, nome: true } },
      criador: { columns: { nome: true } },
    },
    orderBy: desc(schema.entradaEstoque.criadoEm),
  });
}

/** Uma linha da conferência como veio do formulário. */
export interface LinhaConferida {
  entra: boolean;
  descricao: string;
  quantidade: unknown;
  unidade: string;
  /** Item existente, ou nulo para criar um com o nome da descrição. */
  itemId: string | null;
  modeloId: string | null;
  codigo: string | null;
  valorUnitario: number | null;
  origem: LinhaDaEntrada["origem"];
  ean?: string | null;
}

/** Trava os itens e devolve o saldo de cada um (para ajuste e "define"). */
async function saldosTravados(tx: Transacao, empresaId: string, ids: string[]): Promise<Map<string, number>> {
  const saldos = new Map<string, number>();
  if (!ids.length) return saldos;
  await tx
    .select({ id: schema.itemEstoque.id })
    .from(schema.itemEstoque)
    .where(and(eq(schema.itemEstoque.empresaId, empresaId), inArray(schema.itemEstoque.id, ids)))
    .for("update");
  const linhas = await tx
    .select({ itemId: schema.movimentoEstoque.itemId, s: sql<string>`coalesce(sum(${schema.movimentoEstoque.quantidade}), 0)` })
    .from(schema.movimentoEstoque)
    .where(inArray(schema.movimentoEstoque.itemId, ids))
    .groupBy(schema.movimentoEstoque.itemId);
  for (const id of ids) saldos.set(id, 0);
  for (const l of linhas) saldos.set(l.itemId, arredondar(Number(l.s)));
  return saldos;
}

/**
 * Lança a entrada: cada linha marcada vira (ou encontra) um item e soma no
 * saldo. A mesma NF-e (pela chave de acesso) não entra duas vezes.
 */
export async function lancarEntrada(
  quem: QuemLanca,
  entradaId: string,
  cabecalho: { numero: string | null; fornecedor: string | null; emitidaEm: string | null },
  linhas: LinhaConferida[],
): Promise<{ itens: number; modo: ModoDaEntrada }> {
  const marcadas = linhas.filter((l) => l.entra);
  if (!marcadas.length) throw new ErroEstoque("Marque pelo menos um item para entrar no estoque.");
  for (const l of marcadas) {
    if (!l.descricao.trim() && !l.itemId) throw new ErroEstoque("Toda linha marcada precisa de um item ou de uma descrição.");
  }

  try {
    return await db.transaction(async (tx) => {
      const [entrada] = await tx
        .select()
        .from(schema.entradaEstoque)
        .where(and(eq(schema.entradaEstoque.id, entradaId), eq(schema.entradaEstoque.empresaId, quem.empresaId)))
        .for("update");
      if (!entrada) throw new ErroEstoque("Entrada não encontrada.");
      if (entrada.situacao !== "rascunho") throw new ErroEstoque("Esta entrada já foi lançada.");
      const modo = entrada.modo;
      // Soma pede quantidade maior que zero; "define" aceita zero (não tem mais); cadastro ignora.
      for (const l of marcadas) {
        const q = modo === "define" ? numeroSolto(l.quantidade) : quantidadeValida(l.quantidade);
        if (modo !== "cadastro" && (q === null || q < 0)) throw new ErroEstoque(`Quantidade inválida em "${l.descricao || "linha sem nome"}".`);
      }
      const observacao = [cabecalho.numero ? `Nota/pedido ${cabecalho.numero}` : null, cabecalho.fornecedor].filter(Boolean).join(" · ") || null;
      /** No modo "define", o total contado de cada item (duas linhas do mesmo item somam). */
      const definidos = new Map<string, number>();

      const finais: LinhaDaEntrada[] = [];
      for (const l of linhas) {
        const quantidade =
          modo === "define" ? arredondar(Math.max(0, numeroSolto(l.quantidade) ?? 0)) : (quantidadeValida(l.quantidade) ?? 0);
        let itemId: string | null = null;
        if (l.entra) {
          if (l.itemId) {
            const item = await itemDaEmpresa(tx, quem.empresaId, l.itemId);
            if (!item) throw new ErroEstoque("Um dos itens escolhidos não existe mais. Recarregue a página.");
            itemId = item.id;
          } else {
            itemId = await garantirItem(tx, quem.empresaId, {
              nome: l.descricao,
              unidade: l.unidade,
              codigo: l.codigo,
              modeloId: l.modeloId,
              ean: l.ean,
              custo: l.valorUnitario,
            });
          }
          // Item existente: o valor que veio agora vale; o código de barras só entra
          // em item que ainda não tem, e se nenhum outro da empresa já o usa.
          if (l.itemId && l.valorUnitario !== null && l.valorUnitario >= 0) {
            await tx.update(schema.itemEstoque).set({ custo: String(l.valorUnitario) }).where(eq(schema.itemEstoque.id, itemId));
          }
          const ean = l.itemId ? eanValido(l.ean) : null;
          if (ean) {
            const dono = await tx.query.itemEstoque.findFirst({
              where: and(eq(schema.itemEstoque.empresaId, quem.empresaId), eq(schema.itemEstoque.ean, ean)),
              columns: { id: true },
            });
            if (!dono) {
              await tx
                .update(schema.itemEstoque)
                .set({ ean })
                .where(and(eq(schema.itemEstoque.id, itemId), isNull(schema.itemEstoque.ean)));
            }
          }
          if (modo === "soma") {
            await tx.insert(schema.movimentoEstoque).values({
              empresaId: quem.empresaId,
              itemId,
              quantidade: String(quantidade),
              motivo: "entrada",
              entradaId: entrada.id,
              observacao,
              usuarioId: quem.id,
              origem: "web",
            });
          } else if (modo === "define") {
            definidos.set(itemId, arredondar((definidos.get(itemId) ?? 0) + quantidade));
          }
        }
        finais.push({
          descricao: l.descricao.trim().slice(0, 300),
          quantidade,
          unidade: normalizarUnidade(l.unidade),
          codigo: l.codigo,
          valorUnitario: l.valorUnitario,
          origem: l.origem,
          entra: l.entra,
          motivo: null,
          itemId,
          modeloId: l.modeloId,
          ean: eanValido(l.ean),
        });
      }

      // "O que tem hoje na loja": o saldo de cada item passa a ser o da planilha.
      if (modo === "define" && definidos.size) {
        const saldos = await saldosTravados(tx, quem.empresaId, [...definidos.keys()]);
        const ajustes = ajustesDaContagem(definidos, saldos);
        if (ajustes.length) {
          await tx.insert(schema.movimentoEstoque).values(
            ajustes.map((a) => ({
              empresaId: quem.empresaId,
              itemId: a.itemId,
              quantidade: String(a.diferenca),
              motivo: "ajuste",
              entradaId: entrada.id,
              observacao: observacao ? `Carga inicial · ${observacao}` : "Carga inicial (planilha)",
              usuarioId: quem.id,
              origem: "web",
            })),
          );
        }
      }

      await tx
        .update(schema.entradaEstoque)
        .set({
          situacao: "lancada",
          numero: cabecalho.numero?.trim().slice(0, 60) || null,
          fornecedor: cabecalho.fornecedor?.trim().slice(0, 200) || null,
          emitidaEm: cabecalho.emitidaEm && /^\d{4}-\d{2}-\d{2}$/.test(cabecalho.emitidaEm) ? cabecalho.emitidaEm : null,
          itensLidos: finais,
          lancadaPor: quem.id,
          lancadaEm: new Date(),
        })
        .where(eq(schema.entradaEstoque.id, entrada.id));
      return { itens: marcadas.length, modo };
    });
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    if (err.code === "23505" || err.cause?.code === "23505") {
      throw new ErroEstoque("Esta nota fiscal (mesma chave de acesso) já foi lançada no estoque.");
    }
    throw e;
  }
}

export interface LinhaAMao {
  /** Nome do item: se já existir (mesma chave), soma nele; senão, cria. */
  nome: string;
  quantidade: unknown;
  unidade: string;
}

/**
 * Adicionar à mão, sem nota: cria a entrada e já lança, numa ida só. Fica no
 * histórico como entrada "à mão", com quem lançou e a observação.
 */
export async function lancarAMao(
  quem: QuemLanca,
  cabecalho: { numero: string | null; fornecedor: string | null; emitidaEm: string | null },
  linhas: LinhaAMao[],
): Promise<{ entradaId: string; itens: number }> {
  const validas = linhas.filter((l) => l.nome.trim());
  if (!validas.length) throw new ErroEstoque("Escreva pelo menos um item com a quantidade.");
  const [entrada] = await db
    .insert(schema.entradaEstoque)
    .values({ empresaId: quem.empresaId, leitura: "manual", criadoPor: quem.id })
    .returning({ id: schema.entradaEstoque.id });
  try {
    const r = await lancarEntrada(
      quem,
      entrada.id,
      cabecalho,
      validas.map((l) => ({
        entra: true,
        descricao: l.nome,
        quantidade: l.quantidade,
        unidade: l.unidade,
        itemId: null,
        modeloId: null,
        codigo: null,
        valorUnitario: null,
        origem: "lista",
      })),
    );
    return { entradaId: entrada.id, itens: r.itens };
  } catch (e) {
    // Não deu: a ficha vazia não fica para trás.
    await db.delete(schema.entradaEstoque).where(eq(schema.entradaEstoque.id, entrada.id));
    throw e;
  }
}

/** Desfaz uma entrada lançada por engano: o que ela somou sai do saldo, com estorno no livro. */
export async function desfazerEntrada(quem: QuemLanca, entradaId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [entrada] = await tx
      .select({ id: schema.entradaEstoque.id, situacao: schema.entradaEstoque.situacao, numero: schema.entradaEstoque.numero })
      .from(schema.entradaEstoque)
      .where(and(eq(schema.entradaEstoque.id, entradaId), eq(schema.entradaEstoque.empresaId, quem.empresaId)))
      .for("update");
    if (!entrada) throw new ErroEstoque("Entrada não encontrada.");
    if (entrada.situacao !== "lancada") throw new ErroEstoque("Só dá para desfazer uma entrada lançada.");
    const somado = await tx
      .select({ itemId: schema.movimentoEstoque.itemId, total: sql<string>`sum(${schema.movimentoEstoque.quantidade})` })
      .from(schema.movimentoEstoque)
      .where(eq(schema.movimentoEstoque.entradaId, entrada.id))
      .groupBy(schema.movimentoEstoque.itemId);
    const estornos = somado.filter((s) => Math.abs(Number(s.total)) >= 0.0005);
    if (estornos.length) {
      await tx.insert(schema.movimentoEstoque).values(
        estornos.map((s) => ({
          empresaId: quem.empresaId,
          itemId: s.itemId,
          quantidade: String(arredondar(-Number(s.total))),
          motivo: "estorno",
          entradaId: entrada.id,
          observacao: `Entrada ${entrada.numero ?? ""} desfeita`.replace(/\s+/g, " "),
          usuarioId: quem.id,
          origem: "web",
        })),
      );
    }
    await tx
      .update(schema.entradaEstoque)
      .set({ situacao: "desfeita", desfeitaPor: quem.id, desfeitaEm: new Date() })
      .where(eq(schema.entradaEstoque.id, entrada.id));
  });
}

/** Descarta o rascunho: a ficha some e os arquivos vão para a lixeira do Drive (30 dias para voltar). */
export async function descartarRascunho(quem: QuemLanca, entradaId: string): Promise<void> {
  const entrada = await entradaDaEmpresa(quem.empresaId, entradaId);
  if (!entrada) throw new ErroEstoque("Entrada não encontrada.");
  if (entrada.situacao !== "rascunho") throw new ErroEstoque("Entrada lançada não se descarta: use “Desfazer entrada”.");
  await db.delete(schema.entradaEstoque).where(eq(schema.entradaEstoque.id, entrada.id));
  for (const a of entrada.arquivos) {
    if (!a.driveId) continue;
    try {
      await moverParaLixeira(a.driveId);
    } catch (e) {
      console.error(`[estoque] arquivo ${a.driveId} da entrada descartada não foi para a lixeira`, e);
    }
  }
}

// ------------------------------------------------------------------ histórico

export async function movimentos(empresaId: string, filtro: { itemId?: string | null; clienteId?: string | null } = {}) {
  return db.query.movimentoEstoque.findMany({
    where: and(
      eq(schema.movimentoEstoque.empresaId, empresaId),
      filtro.itemId ? eq(schema.movimentoEstoque.itemId, filtro.itemId) : undefined,
      filtro.clienteId ? eq(schema.movimentoEstoque.clienteId, filtro.clienteId) : undefined,
    ),
    with: {
      item: { columns: { id: true, nome: true, unidade: true, custo: true } },
      usuario: { columns: { nome: true } },
      ordemServico: { columns: { id: true, numero: true } },
      entrada: { columns: { id: true, numero: true, fornecedor: true } },
      saida: { columns: { id: true, motivo: true, situacao: true } },
      cliente: { columns: { id: true, nome: true } },
      projeto: { columns: { id: true, titulo: true } },
    },
    orderBy: desc(schema.movimentoEstoque.criadoEm),
    limit: 2000,
  });
}

// ------------------------------------------------------------------ saída avulsa (rodada 3)

export interface NovaSaida {
  motivo: string;
  clienteId: string | null;
  projetoId: string | null;
  observacao: string | null;
  linhas: { itemId: string; quantidade: unknown }[];
}

/**
 * Saída avulsa: o material que sai sem OS (venda no balcão, obra, garantia,
 * perda, uso interno). Venda e obra pedem o cliente ou o projeto, para dar o
 * custo de material por obra. O saldo pode ficar negativo, como na OS.
 */
export async function lancarSaida(quem: QuemLanca, nova: NovaSaida): Promise<{ saidaId: string; itens: number }> {
  if (!(nova.motivo in MOTIVOS_SAIDA)) throw new ErroEstoque("Escolha o motivo da saída.");
  const motivo = nova.motivo as MotivoSaida;
  const linhas = nova.linhas.filter((l) => l.itemId);
  if (!linhas.length) throw new ErroEstoque("Escolha pelo menos um item.");
  for (const l of linhas) {
    if (quantidadeValida(l.quantidade) === null) throw new ErroEstoque("Toda linha precisa da quantidade (maior que zero).");
  }

  return db.transaction(async (tx) => {
    let clienteId = nova.clienteId;
    let projetoId = nova.projetoId;
    if (projetoId) {
      const p = await tx.query.projeto.findFirst({
        where: and(eq(schema.projeto.id, projetoId), eq(schema.projeto.empresaId, quem.empresaId)),
        columns: { id: true, clienteId: true },
      });
      if (!p) throw new ErroEstoque("Projeto não encontrado.");
      if (clienteId && clienteId !== p.clienteId) throw new ErroEstoque("Esse projeto é de outro cliente.");
      clienteId = p.clienteId;
    }
    if (clienteId) {
      const c = await tx.query.cliente.findFirst({
        where: and(eq(schema.cliente.id, clienteId), eq(schema.cliente.empresaId, quem.empresaId)),
        columns: { id: true },
      });
      if (!c) throw new ErroEstoque("Cliente não encontrado.");
    } else projetoId = null;
    if (MOTIVOS_SAIDA[motivo].exigeCliente && !clienteId) {
      throw new ErroEstoque(`${MOTIVOS_SAIDA[motivo].rotulo}: diga para qual cliente ou obra.`);
    }

    const ids = [...new Set(linhas.map((l) => l.itemId))];
    const itens = await tx.query.itemEstoque.findMany({
      where: and(eq(schema.itemEstoque.empresaId, quem.empresaId), inArray(schema.itemEstoque.id, ids)),
      columns: { id: true },
    });
    if (itens.length !== ids.length) throw new ErroEstoque("Um dos itens não existe mais. Recarregue a página.");

    const [saida] = await tx
      .insert(schema.saidaEstoque)
      .values({
        empresaId: quem.empresaId,
        motivo,
        clienteId,
        projetoId,
        observacao: nova.observacao?.trim().slice(0, 500) || null,
        criadoPor: quem.id,
      })
      .returning({ id: schema.saidaEstoque.id });
    await tx.insert(schema.movimentoEstoque).values(
      linhas.map((l) => ({
        empresaId: quem.empresaId,
        itemId: l.itemId,
        quantidade: String(-(quantidadeValida(l.quantidade) ?? 0)),
        motivo: "saida",
        saidaId: saida.id,
        clienteId,
        projetoId,
        observacao: MOTIVOS_SAIDA[motivo].rotulo + (nova.observacao?.trim() ? ` · ${nova.observacao.trim().slice(0, 200)}` : ""),
        usuarioId: quem.id,
        origem: "web",
      })),
    );
    return { saidaId: saida.id, itens: linhas.length };
  });
}

/** Desfaz uma saída lançada por engano: o material volta, com estorno no histórico. */
export async function desfazerSaida(quem: QuemLanca, saidaId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [saida] = await tx
      .select({ id: schema.saidaEstoque.id, situacao: schema.saidaEstoque.situacao, clienteId: schema.saidaEstoque.clienteId, projetoId: schema.saidaEstoque.projetoId })
      .from(schema.saidaEstoque)
      .where(and(eq(schema.saidaEstoque.id, saidaId), eq(schema.saidaEstoque.empresaId, quem.empresaId)))
      .for("update");
    if (!saida) throw new ErroEstoque("Saída não encontrada.");
    if (saida.situacao !== "lancada") throw new ErroEstoque("Esta saída já foi desfeita.");
    const somado = await tx
      .select({ itemId: schema.movimentoEstoque.itemId, total: sql<string>`sum(${schema.movimentoEstoque.quantidade})` })
      .from(schema.movimentoEstoque)
      .where(eq(schema.movimentoEstoque.saidaId, saida.id))
      .groupBy(schema.movimentoEstoque.itemId);
    const estornos = somado.filter((x) => Math.abs(Number(x.total)) >= 0.0005);
    if (estornos.length) {
      await tx.insert(schema.movimentoEstoque).values(
        estornos.map((x) => ({
          empresaId: quem.empresaId,
          itemId: x.itemId,
          quantidade: String(arredondar(-Number(x.total))),
          motivo: "estorno",
          saidaId: saida.id,
          clienteId: saida.clienteId,
          projetoId: saida.projetoId,
          observacao: "Saída desfeita",
          usuarioId: quem.id,
          origem: "web",
        })),
      );
    }
    await tx
      .update(schema.saidaEstoque)
      .set({ situacao: "desfeita", desfeitaPor: quem.id, desfeitaEm: new Date() })
      .where(eq(schema.saidaEstoque.id, saida.id));
  });
}

// ------------------------------------------------------------------ contagem de inventário (rodada 3)

export interface NovaContagem {
  origem: "web" | "app";
  observacao?: string | null;
  /** Id gerado no celular: o reenvio da fila não lança duas vezes. */
  idCliente?: string | null;
  /** A hora do aparelho ao enviar, para acertar o `contadoEm` das linhas. */
  enviadoEm?: unknown;
  linhas: { itemId: string; contado: unknown; ean?: string | null; contadoEm?: unknown }[];
}

/** A hora no relógio que carimba o livro. O do site pode estar atrás, e o que acabou de sair pareceria mais novo que a contagem. */
async function relogioDoBanco(): Promise<Date> {
  const [{ ms }] = await db.execute<{ ms: number }>(sql`select extract(epoch from clock_timestamp())::float8 * 1000 as ms`);
  return new Date(ms);
}

/** O que aconteceu com cada item depois da hora em que foi contado. */
async function mexidoDesde(tx: Transacao, momentos: Map<string, Date>) {
  const desde = new Date(Math.min(...[...momentos.values()].map((d) => d.getTime())));
  const linhas = await tx
    .select({
      itemId: schema.movimentoEstoque.itemId,
      quantidade: schema.movimentoEstoque.quantidade,
      criadoEm: schema.movimentoEstoque.criadoEm,
      motivo: schema.movimentoEstoque.motivo,
      osId: schema.movimentoEstoque.ordemServicoId,
      osIniciadaEm: schema.ordemServico.iniciadaEm,
    })
    .from(schema.movimentoEstoque)
    .leftJoin(schema.ordemServico, eq(schema.ordemServico.id, schema.movimentoEstoque.ordemServicoId))
    .where(and(inArray(schema.movimentoEstoque.itemId, [...momentos.keys()]), gt(schema.movimentoEstoque.criadoEm, desde)));
  return mexeuDepoisDeContar(
    momentos,
    linhas.map((l) => ({ ...l, quantidade: Number(l.quantidade), acerto: l.motivo === "ajuste" })),
  );
}

/** As últimas contagens que a pessoa fechou: o navegador esquece o rascunho delas. */
export async function contagensFechadas(empresaId: string, usuarioId: string): Promise<string[]> {
  const linhas = await db
    .select({ idCliente: schema.contagemEstoque.idCliente })
    .from(schema.contagemEstoque)
    .where(
      and(
        eq(schema.contagemEstoque.empresaId, empresaId),
        eq(schema.contagemEstoque.criadoPor, usuarioId),
        isNotNull(schema.contagemEstoque.idCliente),
      ),
    )
    .orderBy(desc(schema.contagemEstoque.criadoEm))
    .limit(30);
  return linhas.flatMap((l) => (l.idCliente ? [l.idCliente] : []));
}

/**
 * Fecha uma contagem: o saldo de cada item contado passa a ser o número contado
 * (a diferença vira ajuste no livro), mais o que entrou ou saiu depois de contado:
 * a contagem pode levar a tarde, e a do celular pode chegar horas depois. Se alguém
 * contou o item mais tarde, vale o número mais novo. O que não foi contado fica como
 * está. Código de barras lido na contagem fica gravado no item.
 *
 * `mantidos`: em quantos itens o que aconteceu depois de contado foi mantido.
 */
export async function lancarContagem(
  quem: QuemLanca,
  nova: NovaContagem,
): Promise<{ contagemId: string; itens: number; ajustes: number; mantidos: number; repetida: boolean }> {
  if (nova.idCliente) {
    const ja = await db.query.contagemEstoque.findFirst({
      where: and(eq(schema.contagemEstoque.empresaId, quem.empresaId), eq(schema.contagemEstoque.idCliente, nova.idCliente)),
    });
    if (ja) return { contagemId: ja.id, itens: ja.itens, ajustes: ja.ajustes, mantidos: 0, repetida: true };
  }
  const agora = await relogioDoBanco();
  const contados = new Map<string, number>();
  const momentos = new Map<string, Date>();
  const eans = new Map<string, string>();
  for (const l of nova.linhas) {
    const n = numeroSolto(l.contado);
    if (!l.itemId || n === null) continue;
    if (n < 0 || n > 1_000_000) throw new ErroEstoque("Quantidade contada inválida (zero ou mais).");
    // O mesmo item contado em dois lugares da loja soma.
    contados.set(l.itemId, arredondar((contados.get(l.itemId) ?? 0) + n));
    const momento = momentoDaContagem(l.contadoEm, nova.enviadoEm, agora);
    if (momento > (momentos.get(l.itemId) ?? new Date(0))) momentos.set(l.itemId, momento);
    const ean = eanValido(l.ean);
    if (ean) eans.set(l.itemId, ean);
  }
  if (!contados.size) throw new ErroEstoque("Conte pelo menos um item.");

  try {
    return await db.transaction(async (tx) => {
      const ids = [...contados.keys()];
      const existentes = await tx.query.itemEstoque.findMany({
        where: and(eq(schema.itemEstoque.empresaId, quem.empresaId), inArray(schema.itemEstoque.id, ids)),
        columns: { id: true },
      });
      if (existentes.length !== ids.length) throw new ErroEstoque("Um dos itens contados não existe mais.");
      const saldos = await saldosTravados(tx, quem.empresaId, ids);
      const { mexeu, recontados } = await mexidoDesde(tx, momentos);
      const ajustes = ajustesDaContagem(contados, saldos, mexeu).filter((a) => !recontados.has(a.itemId));
      const observacao = nova.observacao?.trim() ? `Contagem · ${nova.observacao.trim().slice(0, 200)}` : "Contagem de inventário";
      const [contagem] = await tx
        .insert(schema.contagemEstoque)
        .values({
          empresaId: quem.empresaId,
          origem: nova.origem,
          observacao: nova.observacao?.trim().slice(0, 300) || null,
          itens: contados.size,
          ajustes: ajustes.length,
          criadoPor: quem.id,
          idCliente: nova.idCliente ?? null,
        })
        .returning({ id: schema.contagemEstoque.id });
      if (ajustes.length) {
        await tx.insert(schema.movimentoEstoque).values(
          ajustes.map((a) => ({
            empresaId: quem.empresaId,
            itemId: a.itemId,
            quantidade: String(a.diferenca),
            motivo: "ajuste",
            contagemId: contagem.id,
            // Sem a explicação, quem contou 50 e lê 46 no histórico acha que o sistema errou.
            observacao: mexeu.get(a.itemId)
              ? `${observacao} (${quantidadeLegivel(contados.get(a.itemId))} em ${formatarInstante(momentos.get(a.itemId)!, false)}; o que mexeu depois foi mantido)`
              : observacao,
            usuarioId: quem.id,
            origem: nova.origem,
          })),
        );
      }
      for (const [itemId, ean] of eans) {
        // Só grava se nenhum outro item já usa esse código.
        const outro = await tx.query.itemEstoque.findFirst({
          where: and(eq(schema.itemEstoque.empresaId, quem.empresaId), eq(schema.itemEstoque.ean, ean)),
          columns: { id: true },
        });
        if (!outro) await tx.update(schema.itemEstoque).set({ ean }).where(eq(schema.itemEstoque.id, itemId));
      }
      const mantidos = new Set([...recontados, ...[...mexeu].filter(([, q]) => q !== 0).map(([itemId]) => itemId)]).size;
      return { contagemId: contagem.id, itens: contados.size, ajustes: ajustes.length, mantidos, repetida: false };
    });
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    if (nova.idCliente && (err.code === "23505" || err.cause?.code === "23505")) {
      const ja = await db.query.contagemEstoque.findFirst({
        where: and(eq(schema.contagemEstoque.empresaId, quem.empresaId), eq(schema.contagemEstoque.idCliente, nova.idCliente)),
      });
      if (ja) return { contagemId: ja.id, itens: ja.itens, ajustes: ja.ajustes, mantidos: 0, repetida: true };
    }
    throw e;
  }
}

/** Grava (ou troca) o código de barras de um item. Recusa se outro item já usa. */
export async function gravarEan(quem: QuemLanca, itemId: string, bruto: string): Promise<string> {
  const ean = eanValido(bruto);
  if (!ean) throw new ErroEstoque("Esse código de barras não é um EAN válido.");
  return db.transaction(async (tx) => {
    const outro = await tx.query.itemEstoque.findFirst({
      where: and(eq(schema.itemEstoque.empresaId, quem.empresaId), eq(schema.itemEstoque.ean, ean)),
      columns: { id: true, nome: true },
    });
    if (outro && outro.id !== itemId) throw new ErroEstoque(`Esse código já é de "${outro.nome}".`);
    const feito = await tx
      .update(schema.itemEstoque)
      .set({ ean })
      .where(and(eq(schema.itemEstoque.id, itemId), eq(schema.itemEstoque.empresaId, quem.empresaId)))
      .returning({ id: schema.itemEstoque.id });
    if (!feito.length) throw new ErroEstoque("Item não encontrado.");
    return ean;
  });
}

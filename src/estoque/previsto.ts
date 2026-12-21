import { and, asc, eq, inArray } from "drizzle-orm";

import { db, schema } from "@/db";

import { previstoDoKit } from "./regras";

/**
 * O material previsto da OS (migração 0033): na instalação, o kit do projeto.
 *
 * É a lista que o app mostra no passo "Materiais" para o técnico confirmar ou
 * ajustar; não mexe no saldo. O que ele confirma vira `os_material` (o usado),
 * e aí sim desconta (`baixa.ts`).
 *
 * Nasce quando a OS de instalação é aberta ou agendada, se ainda não tiver:
 * o kit costuma ser escolhido depois da OS aberta. Não é refeito por cima do
 * que já existe.
 */

type Transacao = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function garantirPrevisto(
  tx: Transacao,
  os: { id: string; empresaId: string; tipo: string; projetoId: string | null },
): Promise<number> {
  if (os.tipo !== "instalacao" || !os.projetoId) return 0;
  const ja = await tx.query.osMaterialPrevisto.findFirst({
    where: eq(schema.osMaterialPrevisto.ordemServicoId, os.id),
    columns: { id: true },
  });
  if (ja) return 0;

  const projeto = await tx.query.projeto.findFirst({
    where: and(eq(schema.projeto.id, os.projetoId), eq(schema.projeto.empresaId, os.empresaId)),
    columns: { inversorModeloId: true, inversorQtd: true, moduloModeloId: true, moduloQtd: true, equipamentos: true },
  });
  if (!projeto) return 0;
  const idsModelos = [projeto.inversorModeloId, projeto.moduloModeloId].filter((x): x is string => Boolean(x));
  const [modelos, itens] = await Promise.all([
    idsModelos.length
      ? tx.query.modeloEquipamento.findMany({
          where: inArray(schema.modeloEquipamento.id, idsModelos),
          columns: { id: true, fabricante: true, modelo: true },
        })
      : Promise.resolve([]),
    tx.query.itemEstoque.findMany({
      where: and(eq(schema.itemEstoque.empresaId, os.empresaId), eq(schema.itemEstoque.ativo, true)),
      columns: { id: true, nome: true, codigo: true, modeloEquipamentoId: true, ean: true },
    }),
  ]);
  const linhas = previstoDoKit(
    {
      inversor: modelos.find((m) => m.id === projeto.inversorModeloId) ?? null,
      inversorQtd: projeto.inversorQtd,
      modulo: modelos.find((m) => m.id === projeto.moduloModeloId) ?? null,
      moduloQtd: projeto.moduloQtd,
      equipamentos: projeto.equipamentos,
    },
    itens,
  );
  if (!linhas.length) return 0;
  await tx.insert(schema.osMaterialPrevisto).values(
    linhas.map((l, i) => ({
      empresaId: os.empresaId,
      ordemServicoId: os.id,
      itemId: l.itemId,
      descricao: l.descricao.slice(0, 300),
      quantidade: String(l.quantidade),
      unidade: l.unidade,
      origem: "kit",
      ordem: i,
    })),
  );
  return linhas.length;
}

/** O previsto de várias OS de uma vez, na ordem do kit — para a tela e para o app. */
export async function previstosDasOs(empresaId: string, osIds: string[]) {
  if (!osIds.length) return [];
  return db.query.osMaterialPrevisto.findMany({
    where: and(eq(schema.osMaterialPrevisto.empresaId, empresaId), inArray(schema.osMaterialPrevisto.ordemServicoId, osIds)),
    with: { item: { columns: { id: true, nome: true, unidade: true } } },
    orderBy: [asc(schema.osMaterialPrevisto.ordem)],
  });
}

export type PrevistoDaOs = Awaited<ReturnType<typeof previstosDasOs>>[number];

/** Como o app recebe cada linha prevista. */
export function serializarPrevisto(p: PrevistoDaOs) {
  return {
    id: p.id,
    itemId: p.itemId,
    nome: p.item?.nome ?? p.descricao,
    unidade: p.item?.unidade ?? p.unidade,
    quantidade: Number(p.quantidade),
    /** kit | manual */
    origem: p.origem,
  };
}

import { and, asc, desc, eq, gt, lt } from "drizzle-orm";

import { avisarEtapa } from "@/avisos/avisos";
import { db, schema } from "@/db";

type Transacao = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * A etapa logo depois do Lead (migração 0021): proposta aprovada, esperando
 * alguém abrir a OS de vistoria. Abrir a OS tira o projeto dela sozinho.
 */
export const ETAPA_ESPERA_VISTORIA = "aguardando_vistoria";

/**
 * A etapa que cada tipo de OS cumpre, quando o modelo da OS não diz
 * (`modelo_os.etapa_slug` vazio, apagado sem querer na tela de modelos).
 * Concluir a OS com o projeto parado nessa etapa anda a esteira.
 */
export const ETAPA_DA_OS: Record<string, string> = {
  vistoria: "vistoria_tecnica",
  instalacao: "execucao",
};

/**
 * Move um projeto para a etapa vizinha na esteira.
 *
 * Move por vizinhança de `ordem`, não por posição numa lista fixa: a esteira é
 * dado, e etapas podem ser criadas, desativadas ou reordenadas sem que isto aqui
 * precise mudar.
 *
 * Toda movimentação grava um evento com quanto tempo o projeto passou na etapa
 * anterior — é desse histórico que sai "onde os projetos travam?" — e quem
 * moveu. Quem move pode ser uma pessoa na tela da esteira ou a conclusão de uma
 * OS; a `observacao` diz qual.
 *
 * Quem cuida da etapa nova é avisado aqui, e não em cada lugar que move: todo
 * jeito de o projeto andar passa por esta função.
 *
 * Só move uma etapa por pedido. Dois cliques na seta, ou a seta e a conclusão da
 * OS no mesmo instante, liam a mesma etapa e o segundo pulava uma: a gravação só
 * vale se o projeto ainda estiver onde foi lido.
 *
 * Devolve a etapa nova, ou null se não moveu: ponta da esteira, ou o projeto já
 * tinha saído da etapa de onde se pediu. Não é erro.
 */
export async function moverNaEsteira(opcoes: {
  empresaId: string;
  projetoId: string;
  direcao: "avancar" | "voltar";
  usuarioId?: string | null;
  observacao?: string | null;
  /** A etapa que a pessoa via quando clicou. Se o projeto já saiu dela, nada acontece. */
  deEtapaId?: string | null;
  /** Quem mais avisar, além de quem cuida da etapa nova. */
  avisarTambem?: string[];
  tx?: Transacao;
}): Promise<{ id: string; nome: string; slug: string } | null> {
  const executor = opcoes.tx ?? db;

  const projeto = await executor.query.projeto.findFirst({
    where: and(
      eq(schema.projeto.id, opcoes.projetoId),
      eq(schema.projeto.empresaId, opcoes.empresaId),
    ),
    with: { etapa: true },
  });
  if (!projeto) return null;
  if (opcoes.deEtapaId && opcoes.deEtapaId !== projeto.etapaId) return null;

  const avancando = opcoes.direcao === "avancar";
  const vizinha = await executor.query.etapa.findFirst({
    where: and(
      eq(schema.etapa.empresaId, projeto.empresaId),
      eq(schema.etapa.ativa, true),
      avancando
        ? gt(schema.etapa.ordem, projeto.etapa.ordem)
        : lt(schema.etapa.ordem, projeto.etapa.ordem),
    ),
    orderBy: avancando ? asc(schema.etapa.ordem) : desc(schema.etapa.ordem),
  });
  if (!vizinha) return null;

  const agora = new Date();
  const horas = Math.round((agora.getTime() - projeto.etapaDesde.getTime()) / 3_600_000);

  const gravar = async (t: Transacao): Promise<boolean> => {
    const [mudou] = await t
      .update(schema.projeto)
      .set({
        etapaId: vizinha.id,
        etapaDesde: agora,
        atualizadoEm: agora,
        // Prazo da nova etapa, quando ela tem um.
        prazoEtapa: vizinha.prazoPadraoDias
          ? new Date(agora.getTime() + vizinha.prazoPadraoDias * 86_400_000)
          : null,
        situacao: vizinha.terminal ? "concluido" : "em_andamento",
      })
      .where(and(eq(schema.projeto.id, projeto.id), eq(schema.projeto.etapaId, projeto.etapaId)))
      .returning({ id: schema.projeto.id });
    if (!mudou) return false;

    const [evento] = await t
      .insert(schema.projetoEvento)
      .values({
        empresaId: projeto.empresaId,
        projetoId: projeto.id,
        etapaDeId: projeto.etapaId,
        etapaParaId: vizinha.id,
        horasNaEtapaAnterior: horas,
        usuarioId: opcoes.usuarioId ?? null,
        observacao: opcoes.observacao ?? null,
        ocorridoEm: agora,
      })
      .returning({ id: schema.projetoEvento.id });

    await avisarEtapa(t, {
      empresaId: projeto.empresaId,
      projeto,
      eventoId: evento.id,
      etapa: vizinha,
      direcao: opcoes.direcao,
      quemMoveu: opcoes.usuarioId ?? null,
      observacao: opcoes.observacao ?? null,
      tambem: opcoes.avisarTambem,
    });
    return true;
  };

  const moveu = opcoes.tx ? await gravar(opcoes.tx) : await db.transaction(gravar);
  return moveu ? { id: vizinha.id, nome: vizinha.nome, slug: vizinha.slug } : null;
}

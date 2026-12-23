import { and, gte, isNull, lte } from "drizzle-orm";

import { db, schema } from "@/db";
import { configApns } from "@/push/apns";
import { avisarUsuario } from "@/push/avisos";
import { pushConfigurado } from "@/push/fcm";

import { juntarPorPessoa, podeTocar } from "./regras";

/**
 * Leva para o celular os avisos que pediram push.
 *
 * Quem grava o aviso não fala com o Firebase nem com a Apple: a tela não espera
 * a rede, e a rotina do dia, que roda em outro container, usa o mesmo caminho.
 *
 * O aviso já lido no site não toca mais, e o que passou de um dia também não: a
 * essa altura a pessoa já viu no sino. Cada um é reservado antes de enviar, então
 * sai no máximo uma vez — se o envio falhar, continua no sino.
 */

const VALIDADE_MS = 24 * 3_600_000;

export async function rodadaDePush(agora = new Date()): Promise<number> {
  if (!podeTocar(agora)) return 0;
  if (!pushConfigurado() && !configApns()) return 0;
  const { aviso } = schema;
  const reservados = await db
    .update(aviso)
    .set({ pushEm: agora })
    .where(
      and(
        isNull(aviso.pushEm),
        lte(aviso.pushApos, agora),
        isNull(aviso.lidoEm),
        gte(aviso.criadoEm, new Date(agora.getTime() - VALIDADE_MS)),
      ),
    )
    .returning({
      usuarioId: aviso.usuarioId,
      titulo: aviso.titulo,
      texto: aviso.texto,
      tipo: aviso.tipo,
      projetoId: aviso.projetoId,
      ordemServicoId: aviso.ordemServicoId,
      criadoEm: aviso.criadoEm,
    });
  if (!reservados.length) return 0;

  reservados.sort((a, b) => a.criadoEm.getTime() - b.criadoEm.getTime());
  const toques = juntarPorPessoa(reservados);
  for (const t of toques) await avisarUsuario(t.usuarioId, { titulo: t.titulo, corpo: t.corpo, dados: t.dados });
  return toques.length;
}

let ronda: ReturnType<typeof setInterval> | null = null;

/** Chamado uma vez quando o site sobe (`instrumentation.ts`). */
export function iniciarDespacho(intervaloMs = 30_000): void {
  if (ronda) return;
  let ocupado = false;
  ronda = setInterval(async () => {
    if (ocupado) return;
    ocupado = true;
    try {
      await rodadaDePush();
    } catch (e) {
      console.warn("[avisos] a ronda de push falhou:", e instanceof Error ? e.message.split("\nparams:")[0] : e);
    } finally {
      ocupado = false;
    }
  }, intervaloMs);
  ronda.unref?.();
}

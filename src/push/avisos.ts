import { eq, inArray } from "drizzle-orm";

import { avisarPessoas } from "@/avisos/avisos";
import { db, schema } from "@/db";
import { configApns, enviarApns } from "./apns";
import { enviarPush, pushConfigurado, type Aviso } from "./fcm";
import { quandoLegivel, textoDoAviso, type MotivoAviso } from "./texto";

export type { MotivoAviso };

/**
 * Avisa uma pessoa em todos os celulares dela: Android pelo Firebase, iPhone
 * direto pela Apple. Nunca lança: o aviso é um extra — se falhar, a OS já foi
 * atribuída e o técnico vê ao abrir o app.
 */
export async function avisarUsuario(usuarioId: string, aviso: Aviso): Promise<void> {
  if (!pushConfigurado() && !configApns()) return;
  try {
    const aparelhos = await db
      .select({ id: schema.aparelhoPush.id, token: schema.aparelhoPush.token, plataforma: schema.aparelhoPush.plataforma })
      .from(schema.aparelhoPush)
      .where(eq(schema.aparelhoPush.usuarioId, usuarioId));
    if (!aparelhos.length) return;

    const mortos: string[] = [];
    await Promise.all(
      aparelhos.map(async (a) => {
        const resultado = a.plataforma === "ios" ? await enviarApns(a.token, aviso) : await enviarPush(a.token, aviso);
        if (resultado === "token_invalido") mortos.push(a.id);
      }),
    );
    if (mortos.length) await db.delete(schema.aparelhoPush).where(inArray(schema.aparelhoPush.id, mortos));
  } catch (e) {
    console.warn("[push] aviso não saiu:", e instanceof Error ? e.message : e);
  }
}

/**
 * Atalho usado pelo fluxo da OS: monta o texto, deixa no sino do site e toca o
 * celular do responsável. O push sai na hora, sem esperar a ronda dos avisos: OS
 * nova, remarcada ou cancelada muda o dia de quem está na rua.
 */
export async function avisarOs(
  usuarioId: string,
  motivo: MotivoAviso,
  os: { id: string; empresaId: string; numero: number; prioridade: string; clienteId: string; agendadaPara?: string | null },
): Promise<void> {
  try {
    const cliente = await db.query.cliente.findFirst({
      where: eq(schema.cliente.id, os.clienteId),
      columns: { nome: true },
    });
    const aviso = textoDoAviso(motivo, {
      numero: os.numero,
      urgente: os.prioridade === "urgente",
      cliente: cliente?.nome,
      quando: quandoLegivel(os.agendadaPara),
    });
    aviso.dados.osId = os.id;
    await avisarPessoas(db, os.empresaId, [usuarioId], {
      tipo: "os",
      titulo: aviso.titulo,
      texto: aviso.corpo,
      link: `/os/${os.id}`,
      ordemServicoId: os.id,
    });
    await avisarUsuario(usuarioId, aviso);
  } catch (e) {
    console.warn("[push] aviso de OS não saiu:", e instanceof Error ? e.message : e);
  }
}

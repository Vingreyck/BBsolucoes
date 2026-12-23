import { and, asc, eq, gte, inArray, lt } from "drizzle-orm";

import { db, schema } from "@/db";

import { ErroOs, podeVer, type Ator } from "./acesso";
import { diasSeguintes } from "./mensagem-visita";

/**
 * Quem já foi avisado da visita. O aviso fica no histórico da OS com o dia que
 * foi dito ao cliente: remarcou, o que ele sabe não vale mais e a OS volta a pedir
 * o aviso.
 */

const AVISADO = "cliente_avisado";
const ESPERANDO_VISITA = ["aberta", "agendada", "aguardando_peca"] as const;

interface Marcada {
  id: string;
  agendadaPara: Date | null;
}

/** De cada OS cujo cliente já sabe o dia marcado, quando ele foi avisado. */
export async function avisosDaVisita(ordens: Marcada[]): Promise<Map<string, Date>> {
  const dia = new Map(ordens.flatMap((o) => (o.agendadaPara ? [[o.id, o.agendadaPara.toISOString()] as const] : [])));
  if (!dia.size) return new Map();
  const { osEvento } = schema;
  const eventos = await db
    .select({ osId: osEvento.ordemServicoId, quando: osEvento.ocorridoEm, dados: osEvento.dados })
    .from(osEvento)
    .where(and(inArray(osEvento.ordemServicoId, [...dia.keys()]), eq(osEvento.tipo, AVISADO)))
    .orderBy(asc(osEvento.ocorridoEm));
  return new Map(eventos.filter((e) => e.dados?.para === dia.get(e.osId)).map((e) => [e.osId, e.quando]));
}

/** O botão do WhatsApp chama isto em seguida: o dia que o cliente ficou sabendo entra no histórico. */
export async function registrarAvisoDaVisita(ator: Ator, osId: string): Promise<void> {
  const os = await db.query.ordemServico.findFirst({
    where: and(eq(schema.ordemServico.id, osId), eq(schema.ordemServico.empresaId, ator.empresaId)),
    columns: { id: true, responsavelId: true, agendadaPara: true },
  });
  if (!os || !podeVer(ator, os)) throw new ErroOs("nao_encontrada", "Ordem de serviço não encontrada.", 404);
  if (!os.agendadaPara) return;
  // Dois cliques seguidos no botão são um aviso só.
  const ultimo = (await avisosDaVisita([os])).get(os.id);
  if (ultimo && Date.now() - ultimo.getTime() < 10 * 60_000) return;
  await db.insert(schema.osEvento).values({
    empresaId: ator.empresaId,
    ordemServicoId: os.id,
    tipo: AVISADO,
    usuarioId: ator.id,
    origem: ator.origem,
    dados: { para: os.agendadaPara.toISOString() },
  });
}

/**
 * As visitas do próximo dia de trabalho que tem visita, para o escritório
 * confirmar com cada cliente. `agora` é o relógio de parede.
 */
export async function visitasParaConfirmar(empresaId: string, agora: Date) {
  const dias = diasSeguintes(agora.toISOString().slice(0, 10));
  const { ordemServico } = schema;
  const ordens = await db.query.ordemServico.findMany({
    where: and(
      eq(ordemServico.empresaId, empresaId),
      inArray(ordemServico.status, [...ESPERANDO_VISITA]),
      gte(ordemServico.agendadaPara, new Date(`${dias[0]}T00:00:00Z`)),
      lt(ordemServico.agendadaPara, new Date(Date.parse(`${dias[dias.length - 1]}T00:00:00Z`) + 86_400_000)),
    ),
    columns: { id: true, numero: true, tipo: true, agendadaPara: true, projetoId: true },
    with: {
      cliente: { columns: { id: true, nome: true, tipo: true, cidade: true, telefone: true } },
      responsavel: { columns: { nome: true } },
    },
    orderBy: asc(ordemServico.agendadaPara),
  });
  const dia = ordens[0]?.agendadaPara?.toISOString().slice(0, 10) ?? null;
  const doDia = ordens.flatMap((o) => (o.agendadaPara && o.agendadaPara.toISOString().slice(0, 10) === dia ? [{ ...o, agendadaPara: o.agendadaPara }] : []));
  const avisos = await avisosDaVisita(doDia);
  return { dia, visitas: doDia.map((o) => ({ ...o, avisadoEm: avisos.get(o.id) ?? null })) };
}

import { and, desc, eq, gte, inArray, isNull, like, ne, or } from "drizzle-orm";

import { db, schema } from "@/db";

/**
 * O alerta que o próprio portal informa ("inversor offline", "3 alarmes"), num
 * ciclo só: abre uma vez, fica aberto enquanto o portal continuar dizendo que há
 * problema e se fecha quando o portal diz que passou.
 *
 * Antes cada coletor gravava um alerta por rodada: um inversor com defeito dava
 * quinze linhas por dia, e nenhuma se fechava. A tela e o Início carregavam
 * todas, e a que importava sumia no meio.
 */

type Tipo = (typeof schema.tipoAlerta.enumValues)[number];
type Severidade = (typeof schema.severidadeAlerta.enumValues)[number];

/** Resolvido há menos que isto não reabre: quem fechou à mão não vê voltar em uma hora. */
const DESCANSO_MS = 24 * 3_600_000;

/**
 * O sol já está alto? Das 7h às 17h, em Sergipe.
 *
 * O datalogger é alimentado pelo próprio inversor: sem sol ele apaga, e o portal
 * mostra "offline" todo fim de tarde e todo amanhecer. Fora desta janela,
 * offline não diz nada — nem abre alerta, nem fecha.
 */
export function solAlto(agora = new Date()): boolean {
  const hora = (agora.getUTCHours() + 21) % 24; // Sergipe é UTC-3, sem horário de verão
  return hora >= 7 && hora < 17;
}

export async function abrirAlertaDoPortal(a: {
  empresaId: string;
  usinaId: string;
  tipo: Tipo;
  severidade: Severidade;
  codigo: string;
  mensagem: string;
  /** A usina tem um só deste código, e o texto muda ("3 alarmes" → "4 alarmes"). */
  umPorUsina?: boolean;
}): Promise<boolean> {
  const { alerta } = schema;
  const existente = await db.query.alerta.findFirst({
    where: and(
      eq(alerta.empresaId, a.empresaId),
      eq(alerta.usinaId, a.usinaId),
      eq(alerta.tipo, a.tipo),
      eq(alerta.codigoFabricante, a.codigo),
      ...(a.umPorUsina ? [] : [eq(alerta.mensagem, a.mensagem)]),
      or(ne(alerta.status, "resolvido"), gte(alerta.resolvidoEm, new Date(Date.now() - DESCANSO_MS))),
    ),
    orderBy: desc(alerta.abertoEm),
    columns: { id: true, status: true, mensagem: true },
  });

  if (existente) {
    if (existente.status !== "resolvido" && existente.mensagem !== a.mensagem) {
      await db.update(alerta).set({ mensagem: a.mensagem }).where(eq(alerta.id, existente.id));
    }
    return false;
  }

  const gravado = await db
    .insert(alerta)
    .values({
      empresaId: a.empresaId,
      usinaId: a.usinaId,
      tipo: a.tipo,
      severidade: a.severidade,
      mensagem: a.mensagem,
      codigoFabricante: a.codigo,
      abertoEm: new Date(),
    })
    .onConflictDoNothing()
    .returning({ id: alerta.id });
  return gravado.length > 0;
}

/**
 * Fecha os alertas deste portal nas usinas que ele agora diz que estão bem.
 * O que virou OS fica: esse fecha com a OS, por quem foi lá.
 */
export async function fecharAlertasDoPortal(empresaId: string, prefixo: string, usinaIds: string[]): Promise<number> {
  if (!usinaIds.length) return 0;
  const { alerta } = schema;
  const fechados = await db
    .update(alerta)
    .set({ status: "resolvido", resolvidoEm: new Date() })
    .where(
      and(
        eq(alerta.empresaId, empresaId),
        inArray(alerta.usinaId, usinaIds),
        like(alerta.codigoFabricante, `${prefixo}%`),
        ne(alerta.status, "resolvido"),
        isNull(alerta.ordemServicoId),
      ),
    )
    .returning({ id: alerta.id });
  return fechados.length;
}

/**
 * Lista vazia numa conta que já tem usina ligada não é "nada a coletar": é
 * credencial trocada ou permissão perdida. Sem isto a rodada passava como boa, e
 * o parque daquele portal parava de receber leitura sem ninguém saber.
 */
export async function recusarListaVazia(contaPortalId: string, encontradas: number, portal: string): Promise<void> {
  if (encontradas > 0) return;
  const ligadas = await db
    .select({ id: schema.vinculoPortal.id })
    .from(schema.vinculoPortal)
    .innerJoin(schema.usina, eq(schema.usina.id, schema.vinculoPortal.usinaId))
    .where(and(eq(schema.vinculoPortal.contaPortalId, contaPortalId), isNull(schema.usina.arquivadaEm)));
  if (ligadas.length) {
    throw new Error(
      `${portal} respondeu sem nenhuma usina, e esta conta tem ${ligadas.length} no Selebi. ` +
        "Confira se a credencial ou a permissão da API mudou.",
    );
  }
}

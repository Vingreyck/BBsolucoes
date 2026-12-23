import { and, desc, eq, inArray, notInArray, sql } from "drizzle-orm";

import { avisarPessoas } from "@/avisos/avisos";
import { db, schema } from "@/db";
import { voltaAssinado } from "@/portal/regras";
import { avancarPorDocumentos, ETAPAS_DE_DOCUMENTO, naoAndou, situacaoDosDocumentos } from "@/projeto/automatico";
import { moverNaEsteira } from "@/projeto/esteira";

import { ehDoCliente, ROTULO_PEDIDO } from "./cobranca";

/**
 * Devolver um documento ao cliente (foto tremida, cortada, sem a assinatura), e
 * aceitar: o papel assinado que chegou pelo link, ou o devolvido por engano.
 *
 * O arquivo não sai da pasta nem do Drive: só deixa de contar como entregue. Com
 * isso ele volta para a cobrança, com o motivo, e aparece de novo no link do
 * cliente para mandar outro.
 */

export interface PedidoSobreDocumento {
  empresaId: string;
  /** O dossiê aberto na tela. O documento da pessoa (CNH) aparece em todos os dela. */
  projetoId: string;
  documentoId: string;
  usuarioId: string;
  /** O papel de quem pede cuida deste tipo? (`AcessoDocumentos.pode`) */
  pode: (tipo: string) => boolean;
}

/** O que está assim ainda não foi entregue pelo cliente: não há o que devolver. */
const NAO_ENTREGUE = ["devolvido", "trabalho", "aguardando_assinatura"] as const;

export function podeDevolver(d: { tipo: string; status: string }): boolean {
  return ehDoCliente(d.tipo) && !(NAO_ENTREGUE as readonly string[]).includes(d.status);
}

/** O que espera um "está certo": o papel assinado que o cliente mandou e o que foi devolvido. */
const ACEITAVEL = ["conferir", "devolvido"] as const;

export function podeAceitar(d: { status: string }): boolean {
  return (ACEITAVEL as readonly string[]).includes(d.status);
}

async function abrir(p: PedidoSobreDocumento) {
  const [projeto, documento] = await Promise.all([
    db.query.projeto.findFirst({
      where: and(eq(schema.projeto.id, p.projetoId), eq(schema.projeto.empresaId, p.empresaId)),
      columns: { id: true, clienteId: true, etapaId: true, situacao: true, responsavelId: true, protocoloConcessionaria: true },
      with: { cliente: { columns: { nome: true } } },
    }),
    db.query.documento.findFirst({
      where: and(eq(schema.documento.id, p.documentoId), eq(schema.documento.empresaId, p.empresaId)),
      columns: { id: true, tipo: true, status: true, projetoId: true, clienteId: true, nomeArquivo: true, criadoEm: true },
    }),
  ]);
  if (!projeto || !documento) return null;
  const deste = documento.projetoId ? documento.projetoId === projeto.id : documento.clienteId === projeto.clienteId;
  return deste && p.pode(documento.tipo) ? { projeto, documento } : null;
}

const NAO_ACHEI = { erro: "Não achei este documento neste dossiê." };

/** `etapa`: para onde o projeto foi por causa disto. Nulo se ficou onde estava. */
export type RespostaSobreDocumento = { erro: string } | { etapa: string | null };

export async function devolverDocumento(p: PedidoSobreDocumento & { motivo: string }): Promise<RespostaSobreDocumento> {
  const achado = await abrir(p);
  if (!achado) return NAO_ACHEI;
  const { projeto, documento } = achado;
  if (!podeDevolver(documento)) return { erro: "Este documento não é do cliente mandar, ou já foi devolvido." };
  const motivo = p.motivo.replace(/\s+/g, " ").trim().slice(0, 400);
  if (!motivo) return { erro: "Diga por que o documento não serviu: é o que o cliente vai ler." };

  const mudou = await db.transaction(async (tx) => {
    const [linha] = await tx
      .update(schema.documento)
      .set({ status: "devolvido", devolvidoMotivo: motivo, devolvidoEm: new Date() })
      // Dois cliques, ou duas pessoas ao mesmo tempo: só o primeiro devolve.
      .where(and(eq(schema.documento.id, documento.id), notInArray(schema.documento.status, [...NAO_ENTREGUE])))
      .returning({ id: schema.documento.id });
    if (!linha) return false;
    await tx.insert(schema.documentoAcesso).values({
      empresaId: p.empresaId,
      documentoId: documento.id,
      descricao: `${documento.nomeArquivo}: ${motivo}`,
      usuarioId: p.usuarioId,
      acao: "devolveu",
    });
    // Sem contrato assinado na pasta, o dia da assinatura também não vale mais.
    if (documento.tipo === "contrato" && documento.projetoId) {
      await tx
        .update(schema.projeto)
        .set({ contratoAssinadoEm: null })
        .where(
          and(
            eq(schema.projeto.id, documento.projetoId),
            sql`not exists (select 1 from documento d where d.projeto_id = ${documento.projetoId} and d.tipo = 'contrato' and d.status = 'assinado')`,
          ),
        );
    }
    return true;
  });
  if (!mudou) return { erro: "Este documento já tinha sido devolvido." };

  const rotulo = ROTULO_PEDIDO[documento.tipo] ?? "Documento";
  const voltou = await voltarSePrecisar(p, projeto, rotulo).catch((e) => naoAndou(projeto.id, e));
  // Quem fala com o cliente precisa saber. Se o projeto voltou, o aviso da etapa já diz.
  if (!voltou) {
    await avisarPessoas(
      db,
      p.empresaId,
      [projeto.responsavelId],
      {
        tipo: "documento",
        titulo: `${projeto.cliente.nome}: ${rotulo.toLowerCase()} não serviu`,
        texto: `${motivo} Peça outro ao cliente pelo dossiê.`,
        link: `/documentos/${projeto.id}`,
        projetoId: projeto.id,
        chave: `doc-devolvido:${documento.id}`,
      },
      { repetido: "atualizar", menos: p.usuarioId },
    );
  }
  return { etapa: voltou };
}

/**
 * O projeto andou sozinho porque este documento chegou, e ele não serviu: volta.
 *
 * Só desfaz o último passo, e só se foi a papelada que o deu. Se alguém moveu à
 * mão, ou o projeto já seguiu adiante, ele fica onde está e o documento entra na
 * cobrança do mesmo jeito.
 */
async function voltarSePrecisar(
  p: PedidoSobreDocumento,
  projeto: { id: string; clienteId: string; etapaId: string; situacao: string; protocoloConcessionaria: string | null },
  rotulo: string,
): Promise<string | null> {
  if (projeto.situacao !== "em_andamento") return null;
  const ultimo = await db.query.projetoEvento.findFirst({
    where: eq(schema.projetoEvento.projetoId, projeto.id),
    columns: { etapaParaId: true, observacao: true },
    with: {
      etapaDe: { columns: { id: true, slug: true, ordem: true } },
      etapaPara: { columns: { ordem: true } },
    },
    orderBy: desc(schema.projetoEvento.ocorridoEm),
  });
  const de = ultimo?.etapaDe;
  if (!de || ultimo.etapaParaId !== projeto.etapaId) return null;
  // O último passo foi para trás: já voltou uma vez por isto.
  if (de.ordem > ultimo.etapaPara.ordem) return null;
  if (!ETAPAS_DE_DOCUMENTO.has(de.slug) || !ultimo.observacao?.startsWith("Automático:")) return null;

  const situacao = (await situacaoDosDocumentos(p.empresaId, [{ ...projeto, etapa: de }])).get(projeto.id);
  if (!situacao || situacao.pronto) return null;
  const nova = await moverNaEsteira({
    empresaId: p.empresaId,
    projetoId: projeto.id,
    direcao: "voltar",
    usuarioId: p.usuarioId,
    deEtapaId: projeto.etapaId,
    observacao: `Automático: ${rotulo.toLowerCase()} voltou para o cliente.`,
  });
  return nova?.nome ?? null;
}

/** Está certo: o documento passa a contar, e a esteira confere de novo. */
export async function aceitarDocumento(p: PedidoSobreDocumento): Promise<RespostaSobreDocumento> {
  const achado = await abrir(p);
  if (!achado) return NAO_ACHEI;
  const { projeto, documento } = achado;

  const mudou = await db.transaction(async (tx) => {
    const [linha] = await tx
      .update(schema.documento)
      .set({ status: voltaAssinado(documento.tipo) ? "assinado" : "indefinido", devolvidoMotivo: null, devolvidoEm: null })
      .where(and(eq(schema.documento.id, documento.id), inArray(schema.documento.status, [...ACEITAVEL])))
      .returning({ id: schema.documento.id });
    if (!linha) return false;
    await tx.insert(schema.documentoAcesso).values({
      empresaId: p.empresaId,
      documentoId: documento.id,
      descricao: documento.nomeArquivo,
      usuarioId: p.usuarioId,
      acao: "aceitou",
    });
    // O dia da assinatura é o que ele mandou, e não o que alguém conferiu.
    if (documento.tipo === "contrato" && documento.projetoId) {
      await tx
        .update(schema.projeto)
        .set({ contratoAssinadoEm: sql`coalesce(${schema.projeto.contratoAssinadoEm}, ${documento.criadoEm.toISOString()}::timestamptz)` })
        .where(eq(schema.projeto.id, documento.projetoId));
    }
    return true;
  });
  if (!mudou) return { erro: "Este documento já tinha sido aceito." };
  return {
    etapa: await avancarPorDocumentos(p.empresaId, projeto.id, p.usuarioId).catch((e) => naoAndou(projeto.id, e)),
  };
}

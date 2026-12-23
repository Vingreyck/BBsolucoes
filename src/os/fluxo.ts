import { randomBytes } from "node:crypto";

import { and, eq, like, notInArray, sql } from "drizzle-orm";

import { avisarEscritorioDaOs } from "@/avisos/avisos";
import { db, schema } from "@/db";
import { violouUnico } from "@/db/erros";
import { sincronizarBaixa } from "@/estoque/baixa";
import { garantirPrevisto } from "@/estoque/previsto";
import { aproveitarVistoria } from "@/projeto/aproveitar-vistoria";
import { avancarPorDocumentos } from "@/projeto/automatico";
import { ETAPA_DA_OS, ETAPA_ESPERA_VISTORIA, moverNaEsteira } from "@/projeto/esteira";
import { avisarOs, type MotivoAviso } from "@/push/avisos";
import { publicar } from "@/rastreamento/hub";

import { ErroOs, podeExecutar, temOs, type Ator } from "./acesso";
import { modeloDoTipo, prazoDaOs } from "./modelos";
import { relogioAgora, relogioDe } from "./relogio";
import {
  numeroOs,
  STATUS_ROTULO,
  type PrioridadeOs,
  type StatusOs,
  type TipoOs,
} from "./tipos";

/**
 * O ciclo de vida da ordem de serviço.
 *
 * Toda mudança passa por `executarAcao`, venha do site ou do app: a mesma
 * regra, a mesma trava, o mesmo histórico. É o que impede o app de concluir
 * uma OS com foto obrigatória faltando só porque o botão do site não deixaria.
 *
 *   aberta ──agendar──▶ agendada ──deslocamento──▶ em_deslocamento
 *     │                    │                             │
 *     └──────iniciar───────┴───────────iniciar───────────┘
 *                          ▼
 *                    em_andamento ◀──retomar── aguardando_peca
 *                     │    │   └──pausar──────────▲
 *              concluir  nao_atendida (volta para "a agendar")
 *                     ▼
 *                 concluida ──reabrir──▶ aberta
 *
 * Cancelar vale de qualquer situação em aberto.
 *
 * O app trabalha sem sinal: cada ação dele traz um `idCliente` gerado no
 * celular. A mesma ação reenviada depois de uma queda de conexão encontra o
 * evento já gravado e não faz nada — nem duplica, nem dá erro.
 */

type Transacao = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface Local {
  latitude?: number | null;
  longitude?: number | null;
  precisao?: number | null;
}

export interface OpcoesAcao extends Local {
  idCliente?: string | null;
  /** A hora do celular. Sem sinal, a ação só chega ao servidor horas depois. */
  ocorridoEm?: Date | null;
}

export interface AgendamentoDeVolta {
  /** Quem volta. Precisa ser alguém ativo da empresa. */
  responsavelId: string;
  /** "2026-10-30" — o dia, no relógio de Sergipe. Sem dia, o escritório marca. */
  dia?: string | null;
}

export type Acao =
  | { tipo: "atribuir"; responsavelId: string | null }
  | { tipo: "agendar"; agendadaPara: Date; motivo?: string | null }
  | { tipo: "deslocamento" }
  | { tipo: "iniciar" }
  | { tipo: "pausar"; motivo: string }
  | { tipo: "retomar" }
  | {
      tipo: "concluir";
      resultado: "resolvido" | "nao_resolvido";
      laudo?: string | null;
      assinaturaNome?: string | null;
      /** Visita de volta para os itens que o técnico deixou para depois ("agendar"). */
      agendamento?: AgendamentoDeVolta | null;
    }
  | { tipo: "nao_atendida"; motivo: string }
  | { tipo: "cancelar"; motivo: string }
  | { tipo: "reabrir"; motivo: string }
  | {
      tipo: "editar";
      descricao?: string;
      prioridade?: PrioridadeOs;
      usinaId?: string | null;
      projetoId?: string | null;
      prazoSla?: Date | null;
    };

export type TipoAcao = Acao["tipo"];

const ABERTAS: readonly StatusOs[] = [
  "aberta",
  "agendada",
  "em_deslocamento",
  "em_andamento",
  "aguardando_peca",
];

/** De quais situações cada ação pode partir. */
const PERMITIDO: Record<TipoAcao, readonly StatusOs[]> = {
  atribuir: ABERTAS,
  agendar: ["aberta", "agendada", "aguardando_peca"],
  deslocamento: ["aberta", "agendada"],
  iniciar: ["aberta", "agendada", "em_deslocamento"],
  pausar: ["em_andamento"],
  retomar: ["aguardando_peca"],
  concluir: ABERTAS,
  nao_atendida: ["agendada", "em_deslocamento", "em_andamento"],
  cancelar: ABERTAS,
  reabrir: ["concluida", "cancelada"],
  editar: ABERTAS,
};

/** Decidir quem atende, quando, e se a OS existe — é da gestão. */
const SO_GESTAO = new Set<TipoAcao>(["atribuir", "agendar", "cancelar", "reabrir", "editar"]);

/** Usados na recusa: "Não dá para iniciar uma OS concluída." */
const VERBO: Record<TipoAcao, string> = {
  atribuir: "trocar o responsável de",
  agendar: "agendar",
  deslocamento: "sair para atender",
  iniciar: "iniciar",
  pausar: "pausar",
  retomar: "retomar",
  concluir: "concluir",
  nao_atendida: "marcar como não atendida",
  cancelar: "cancelar",
  reabrir: "reabrir",
  editar: "editar",
};

// ---------------------------------------------------------------------------

/** 32 caracteres aleatórios, seguros para URL — a chave do link do relatório. */
export function novoTokenRelatorio(): string {
  return randomBytes(24).toString("base64url");
}

/** A hora do celular, se fizer sentido; nunca no futuro. */
function momento(d?: Date | null): Date {
  const agora = new Date();
  if (!d || Number.isNaN(d.getTime())) return agora;
  // Relógio de celular adiantado não pode gravar uma chegada que ainda não houve.
  return d.getTime() > agora.getTime() + 5 * 60_000 ? agora : d;
}

function coordenada(valor: number | null | undefined, limite: number): string | null {
  if (valor === null || valor === undefined || !Number.isFinite(valor)) return null;
  return Math.abs(valor) <= limite ? valor.toFixed(7) : null;
}

function campoRelogio(d: Date | null): string | null {
  return d ? d.toISOString().slice(0, 16) : null;
}

interface Contexto {
  tx: Transacao;
  ator: Ator;
  os: typeof schema.ordemServico.$inferSelect;
  quando: Date;
  opcoes: OpcoesAcao;
  avisos: string[];
  /**
   * O que só pode acontecer depois que a transação fechou — abrir outra OS,
   * por exemplo. Se falhar, a ação já valeu: vira um aviso, e não um erro que
   * faria o app achar que a conclusão foi recusada.
   */
  depois: Array<() => Promise<void>>;
}

/**
 * Grava uma linha do histórico. Só o evento principal da ação leva o
 * `idCliente` — o índice único por ele é o que torna a ação idempotente.
 */
async function evento(
  c: Contexto,
  tipo: string,
  dados?: Record<string, unknown> | null,
  secundario = false,
): Promise<void> {
  await c.tx.insert(schema.osEvento).values({
    empresaId: c.os.empresaId,
    ordemServicoId: c.os.id,
    tipo,
    usuarioId: secundario || c.ator.origem === "sistema" ? null : c.ator.id,
    origem: secundario ? "sistema" : c.ator.origem,
    ocorridoEm: c.quando,
    latitude: secundario ? null : coordenada(c.opcoes.latitude, 90),
    longitude: secundario ? null : coordenada(c.opcoes.longitude, 180),
    precisaoM:
      secundario || c.opcoes.precisao == null || !Number.isFinite(c.opcoes.precisao)
        ? null
        : Math.round(c.opcoes.precisao),
    dados: dados ?? null,
    idCliente: secundario ? null : (c.opcoes.idCliente ?? null),
  });
}

async function atualizar(
  c: Contexto,
  campos: Partial<typeof schema.ordemServico.$inferInsert>,
): Promise<void> {
  await c.tx
    .update(schema.ordemServico)
    .set({ ...campos, atualizadoEm: new Date() })
    .where(eq(schema.ordemServico.id, c.os.id));
}

/**
 * Programa o push para o responsável, para depois que a transação fechar.
 * Quem fez a mudança não é avisado do que ele mesmo fez.
 */
function avisarResponsavel(
  c: Contexto,
  destinoId: string | null,
  motivo: MotivoAviso,
  agendadaPara: Date | null = c.os.agendadaPara,
): void {
  if (!destinoId || destinoId === c.ator.id) return;
  const os = { ...c.os, agendadaPara: campoRelogio(agendadaPara) };
  c.depois.push(() => avisarOs(destinoId, motivo, os));
}

function exigirMotivo(motivo: string | null | undefined, frase: string): string {
  const m = motivo?.trim();
  if (!m) throw new ErroOs("validacao", frase);
  return m.slice(0, 500);
}

async function usuarioDaEmpresa(tx: Transacao | typeof db, empresaId: string, id: string) {
  const u = await tx.query.usuario.findFirst({
    where: and(
      eq(schema.usuario.id, id),
      eq(schema.usuario.empresaId, empresaId),
      eq(schema.usuario.ativo, true),
    ),
    columns: { id: true, nome: true, papel: true },
  });
  if (!u) throw new ErroOs("validacao", "Responsável não encontrado ou desativado.");
  // O estoque não entra na OS (conta a loja no app, mas não recebe OS).
  if (!temOs(u.papel)) throw new ErroOs("validacao", `${u.nome} é do estoque e não recebe ordem de serviço.`);
  return u;
}

// ---------------------------------------------------------------------------
// Visita de volta

/** "2026-10-30" → 30/10 às 08:00 no relógio de Sergipe; nulo se vazio ou inválido. */
export function diaDoRelogio(dia: string | null | undefined): Date | null {
  const m = dia?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 8, 0));
  return Number.isNaN(d.getTime()) || d.getUTCDate() !== +m[3] ? null : d;
}

/**
 * Abre a OS dos itens que a vistoria deixou para depois (sombra, espaço útil,
 * caminho do cabo): mesma casa, mesmo tipo, ligada à OS de origem, só com esses
 * itens no checklist e atribuída a quem o técnico escolheu.
 *
 * Quem conclui a vistoria pode ser o técnico ou o vendedor, que não abrem OS
 * pelo site; aqui a abertura é consequência da conclusão, então ela vale com a
 * permissão da gestão — e só para estes itens, nesta OS.
 */
async function abrirVisitaDeVolta(
  ator: Ator,
  origem: typeof schema.ordemServico.$inferSelect,
  responsavelId: string,
  dia: Date | null,
  deixados: Array<{ descricao: string; observacao: string | null }>,
): Promise<{ id: string; numero: number }> {
  const lista = deixados
    .map((i) => `• ${i.descricao}${i.observacao?.trim() ? ` — ${i.observacao.trim()}` : ""}`)
    .join("\n");
  const nova = await criarOs(
    { ...ator, gestao: true },
    {
      clienteId: origem.clienteId,
      usinaId: origem.usinaId,
      projetoId: origem.projetoId,
      tipo: origem.tipo,
      prioridade: origem.prioridade,
      descricao: `Visita de volta da ${numeroOs(origem.numero)}. Ficou para medir:\n${lista}`,
      responsavelId,
      agendadaPara: dia,
      origem: origem.origem,
      osOrigemId: origem.id,
    },
  );

  // O checklist da visita de volta são só os itens que ficaram.
  await db.delete(schema.osChecklistItem).where(
    and(
      eq(schema.osChecklistItem.ordemServicoId, nova.id),
      notInArray(
        schema.osChecklistItem.descricao,
        deixados.map((i) => i.descricao),
      ),
    ),
  );

  await db.insert(schema.osEvento).values({
    empresaId: origem.empresaId,
    ordemServicoId: origem.id,
    tipo: "retorno",
    usuarioId: ator.id,
    origem: ator.origem,
    dados: { osId: nova.id, numero: nova.numero, itens: deixados.length },
  });
  return nova;
}

/**
 * A visita de volta de uma OS já concluída, quando ninguém escolheu na hora
 * quem volta — o técnico concluiu sem marcar, e a conclusão deixou o aviso
 * "o escritório precisa agendar". É a gestão quem marca, uma vez só.
 */
export async function agendarVisitaDeVolta(
  ator: Ator,
  osId: string,
  volta: AgendamentoDeVolta,
): Promise<{ id: string; numero: number }> {
  if (!ator.gestao) throw new ErroOs("sem_permissao", "Só a gestão agenda a visita de volta.", 403);
  const origem = await db.query.ordemServico.findFirst({
    where: and(eq(schema.ordemServico.id, osId), eq(schema.ordemServico.empresaId, ator.empresaId)),
  });
  if (!origem) throw new ErroOs("nao_encontrada", "Ordem de serviço não encontrada.", 404);
  if (origem.status !== "concluida") {
    throw new ErroOs("transicao_invalida", "A visita de volta é marcada na conclusão; esta OS ainda está aberta.", 409);
  }
  const deixados = await db.query.osChecklistItem.findMany({
    where: and(eq(schema.osChecklistItem.ordemServicoId, origem.id), eq(schema.osChecklistItem.agendar, true)),
    columns: { descricao: true, observacao: true },
  });
  if (!deixados.length) throw new ErroOs("validacao", "Nenhum item ficou para a visita de volta.");
  if (await visitaDeVoltaDe(origem.id)) {
    throw new ErroOs("validacao", "A visita de volta desta OS já foi aberta.", 409);
  }
  const responsavel = await usuarioDaEmpresa(db, origem.empresaId, volta.responsavelId);
  const dia = diaDoRelogio(volta.dia);
  if (volta.dia && !dia) throw new ErroOs("validacao", "O dia da visita de volta é inválido.");
  let nova: { id: string; numero: number };
  try {
    nova = await abrirVisitaDeVolta(ator, origem, responsavel.id, dia, deixados);
  } catch (e) {
    // Dois cliques no mesmo instante: os dois passam pela conferência acima, e o banco barra o segundo.
    if (violouUnico(e, "os_visita_volta_uq")) {
      throw new ErroOs("validacao", "A visita de volta desta OS já foi aberta.", 409);
    }
    throw e;
  }
  publicar(ator.empresaId, { tipo: "os", ordemId: nova.id });
  return nova;
}

/** A visita de volta já aberta desta OS, se houver. */
export async function visitaDeVoltaDe(
  osId: string,
  ex: Transacao | typeof db = db,
): Promise<{ id: string; numero: number } | null> {
  const ja = await ex.query.ordemServico.findFirst({
    where: and(eq(schema.ordemServico.osOrigemId, osId), like(schema.ordemServico.descricao, "Visita de volta%")),
    columns: { id: true, numero: true },
  });
  return ja ?? null;
}

// ---------------------------------------------------------------------------
// Abrir

export interface NovaOs {
  clienteId: string;
  usinaId?: string | null;
  projetoId?: string | null;
  tipo: TipoOs;
  prioridade: PrioridadeOs;
  descricao: string;
  responsavelId?: string | null;
  /** Relógio de Sergipe (ver `relogio.ts`). */
  agendadaPara?: Date | null;
  origem?: "manual" | "alerta" | "cliente";
  osOrigemId?: string | null;
}

/**
 * Abre uma OS, já com o checklist do modelo do tipo dela.
 *
 * O número é o maior da empresa mais um, calculado dentro da transação; duas
 * aberturas no mesmo instante leem o mesmo máximo, e o índice único barra a
 * segunda — que tenta de novo com o número seguinte.
 */
export async function criarOs(ator: Ator, dados: NovaOs): Promise<{ id: string; numero: number }> {
  if (!ator.gestao && ator.origem !== "sistema") {
    throw new ErroOs("sem_permissao", "Só a gestão abre ordem de serviço.", 403);
  }
  const descricao = dados.descricao.trim();
  if (!descricao) throw new ErroOs("validacao", "Descreva o que precisa ser feito.");
  if (descricao.length > 4000) throw new ErroOs("validacao", "A descrição passou de 4.000 caracteres.");

  const empresaId = ator.empresaId;
  const cliente = await db.query.cliente.findFirst({
    where: and(eq(schema.cliente.id, dados.clienteId), eq(schema.cliente.empresaId, empresaId)),
    columns: { id: true },
  });
  if (!cliente) throw new ErroOs("validacao", "Cliente não encontrado.");

  if (dados.usinaId) {
    const usina = await db.query.usina.findFirst({
      where: and(eq(schema.usina.id, dados.usinaId), eq(schema.usina.empresaId, empresaId)),
      columns: { clienteId: true },
    });
    if (!usina) throw new ErroOs("validacao", "Usina não encontrada.");
    if (usina.clienteId && usina.clienteId !== dados.clienteId) {
      throw new ErroOs("validacao", "Essa usina é de outro cliente.");
    }
  }
  if (dados.projetoId) {
    const projeto = await db.query.projeto.findFirst({
      where: and(eq(schema.projeto.id, dados.projetoId), eq(schema.projeto.empresaId, empresaId)),
      columns: { clienteId: true },
    });
    if (!projeto) throw new ErroOs("validacao", "Projeto não encontrado.");
    if (projeto.clienteId !== dados.clienteId) {
      throw new ErroOs("validacao", "Esse projeto é de outro cliente.");
    }
  }

  const modelo = await modeloDoTipo(empresaId, dados.tipo);
  const prazo = prazoDaOs(modelo, dados.prioridade, relogioAgora());

  for (let tentativa = 0; ; tentativa++) {
    try {
      const criada = await db.transaction(async (tx) => {
        let responsavelNome: string | null = null;
        if (dados.responsavelId) {
          responsavelNome = (await usuarioDaEmpresa(tx, empresaId, dados.responsavelId)).nome;
        }

        const [{ proximo }] = await tx
          .select({ proximo: sql<number>`coalesce(max(${schema.ordemServico.numero}), 0) + 1` })
          .from(schema.ordemServico)
          .where(eq(schema.ordemServico.empresaId, empresaId));

        const [os] = await tx
          .insert(schema.ordemServico)
          .values({
            empresaId,
            numero: Number(proximo),
            clienteId: dados.clienteId,
            usinaId: dados.usinaId ?? null,
            projetoId: dados.projetoId ?? null,
            tipo: dados.tipo,
            status: dados.agendadaPara ? "agendada" : "aberta",
            prioridade: dados.prioridade,
            origem: dados.origem ?? "manual",
            descricao,
            responsavelId: dados.responsavelId ?? null,
            abertaPorId: ator.origem === "sistema" ? null : ator.id,
            agendadaPara: dados.agendadaPara ?? null,
            prazoSla: prazo,
            osOrigemId: dados.osOrigemId ?? null,
          })
          .returning();

        if (modelo.itens.length) {
          await tx.insert(schema.osChecklistItem).values(
            modelo.itens.map((item) => ({
              empresaId,
              ordemServicoId: os.id,
              ordem: item.ordem,
              descricao: item.descricao,
              obrigatorio: item.obrigatorio,
              secao: item.secao,
              ajuda: item.ajuda,
              tipoResposta: item.tipoResposta,
              opcoes: item.opcoes,
              unidade: item.unidade,
              fotosMinimas: item.fotosMinimas,
              apenasCamera: item.apenasCamera,
              tipoDocumento: item.tipoDocumento,
              chave: item.chave,
              exigeObservacao: item.exigeObservacao,
              permiteAgendar: item.permiteAgendar,
              aceitaVideo: item.aceitaVideo,
            })),
          );
        }

        const c: Contexto = { tx, ator, os, quando: new Date(), opcoes: {}, avisos: [], depois: [] };
        await evento(c, "criada", {
          tipo: dados.tipo,
          prioridade: dados.prioridade,
          origem: dados.origem ?? "manual",
          ...(dados.osOrigemId ? { osOrigemId: dados.osOrigemId } : {}),
        });
        if (responsavelNome) await evento(c, "atribuida", { de: null, para: responsavelNome });
        if (dados.agendadaPara) {
          await evento(c, "agendada", { de: null, para: campoRelogio(dados.agendadaPara) });
        }

        /**
         * A OS de vistoria é o que a etapa "Aguardando OS de vistoria" espera:
         * aberta para um projeto parado lá, o projeto anda sozinho para a
         * Vistoria técnica. Concluí-la é o que o leva adiante de novo (ver
         * `modelo_os.etapa_slug`).
         */
        if (dados.projetoId && dados.tipo === "vistoria") {
          const projeto = await tx.query.projeto.findFirst({
            where: eq(schema.projeto.id, dados.projetoId),
            with: { etapa: { columns: { slug: true } } },
          });
          if (projeto?.etapa.slug === ETAPA_ESPERA_VISTORIA) {
            const nova = await moverNaEsteira({
              empresaId,
              projetoId: projeto.id,
              direcao: "avancar",
              usuarioId: ator.origem === "sistema" ? null : ator.id,
              deEtapaId: projeto.etapaId,
              observacao: `Automático: ${numeroOs(os.numero)} de vistoria aberta.`,
              tx,
            });
            if (nova) await evento(c, "esteira", { etapa: nova.nome, projetoId: projeto.id }, true);
          }
        }
        // Instalação de um projeto: o kit vira o material previsto, que o técnico confirma no app.
        await garantirPrevisto(tx, os);
        return { id: os.id, numero: os.numero, os };
      });
      if (dados.responsavelId && dados.responsavelId !== ator.id) {
        void avisarOs(dados.responsavelId, "atribuida", {
          ...criada.os,
          agendadaPara: campoRelogio(criada.os.agendadaPara),
        });
      }
      return { id: criada.id, numero: criada.numero };
    } catch (e) {
      if (tentativa < 3 && violouUnico(e, "os_numero_uq")) continue;
      throw e;
    }
  }
}

/**
 * Abre o retorno de um atendimento não resolvido: mesma casa, mesmo tipo,
 * ligado à OS de origem — o histórico mostra as duas visitas como uma história.
 */
export async function abrirRetorno(ator: Ator, osId: string): Promise<{ id: string; numero: number }> {
  const origem = await db.query.ordemServico.findFirst({
    where: and(eq(schema.ordemServico.id, osId), eq(schema.ordemServico.empresaId, ator.empresaId)),
  });
  if (!origem) throw new ErroOs("nao_encontrada", "Ordem de serviço não encontrada.", 404);

  const nova = await criarOs(ator, {
    clienteId: origem.clienteId,
    usinaId: origem.usinaId,
    projetoId: origem.projetoId,
    tipo: origem.tipo,
    prioridade: origem.prioridade === "urgente" ? "urgente" : "alta",
    descricao:
      `Retorno da ${numeroOs(origem.numero)}.` + (origem.laudo ? `\n\nO que ficou pendente: ${origem.laudo}` : ""),
    responsavelId: origem.responsavelId,
    origem: origem.origem,
    osOrigemId: origem.id,
  });

  await db.insert(schema.osEvento).values({
    empresaId: origem.empresaId,
    ordemServicoId: origem.id,
    tipo: "retorno",
    usuarioId: ator.id,
    origem: ator.origem,
    dados: { osId: nova.id, numero: nova.numero },
  });
  return nova;
}

/** Troca a chave do link do relatório — o link antigo para de abrir. */
export async function renovarLinkRelatorio(ator: Ator, osId: string): Promise<string> {
  if (!ator.gestao) throw new ErroOs("sem_permissao", "Só a gestão troca o link do relatório.", 403);
  const token = novoTokenRelatorio();
  const [os] = await db
    .update(schema.ordemServico)
    .set({ relatorioToken: token, atualizadoEm: new Date() })
    .where(and(eq(schema.ordemServico.id, osId), eq(schema.ordemServico.empresaId, ator.empresaId)))
    .returning({ id: schema.ordemServico.id, empresaId: schema.ordemServico.empresaId });
  if (!os) throw new ErroOs("nao_encontrada", "Ordem de serviço não encontrada.", 404);
  await db.insert(schema.osEvento).values({
    empresaId: os.empresaId,
    ordemServicoId: os.id,
    tipo: "relatorio",
    usuarioId: ator.id,
    origem: ator.origem,
  });
  return token;
}

// ---------------------------------------------------------------------------
// Mudar

export interface ResultadoAcao {
  /** A mesma ação já tinha chegado — reenvio do app depois de cair o sinal. */
  repetida: boolean;
  /** Coisas que deram certo e valem ser ditas: "o projeto avançou para…". */
  avisos: string[];
}

export async function executarAcao(
  ator: Ator,
  osId: string,
  acao: Acao,
  opcoes: OpcoesAcao = {},
): Promise<ResultadoAcao> {
  if (opcoes.idCliente) {
    const ja = await db.query.osEvento.findFirst({
      where: and(
        eq(schema.osEvento.empresaId, ator.empresaId),
        eq(schema.osEvento.idCliente, opcoes.idCliente),
      ),
      columns: { id: true },
    });
    if (ja) return { repetida: true, avisos: [] };
  }

  try {
    const resultado = await db.transaction(async (tx) => {
      // FOR UPDATE: duas ações na mesma OS ao mesmo tempo esperam uma pela
      // outra, em vez de as duas lerem "em andamento" e as duas concluírem.
      const [os] = await tx
        .select()
        .from(schema.ordemServico)
        .where(and(eq(schema.ordemServico.id, osId), eq(schema.ordemServico.empresaId, ator.empresaId)))
        .for("update");
      if (!os) throw new ErroOs("nao_encontrada", "Ordem de serviço não encontrada.", 404);

      const autorizado = SO_GESTAO.has(acao.tipo) ? ator.gestao : podeExecutar(ator, os);
      if (!autorizado) {
        throw new ErroOs("sem_permissao", "Você não pode fazer isso nesta ordem de serviço.", 403);
      }
      if (!PERMITIDO[acao.tipo].includes(os.status)) {
        throw new ErroOs(
          "transicao_invalida",
          `Não dá para ${VERBO[acao.tipo]} uma OS que está "${STATUS_ROTULO[os.status] ?? os.status}".`,
          409,
        );
      }

      const c: Contexto = { tx, ator, os, quando: momento(opcoes.ocorridoEm), opcoes, avisos: [], depois: [] };
      await APLICAR[acao.tipo](c, acao as never);
      return { repetida: false, avisos: c.avisos, depois: c.depois };
    });
    for (const fazer of resultado.depois) {
      try {
        await fazer();
      } catch (e) {
        console.error(`[os] ${acao.tipo} de ${osId}: passo posterior falhou`, e);
        resultado.avisos.push("A OS foi concluída, mas a visita de volta não foi criada — avise o escritório.");
      }
    }
    // Quem está com o mapa do campo aberto recarrega a lista: o técnico chegou,
    // concluiu, saiu de campo.
    publicar(ator.empresaId, { tipo: "os", ordemId: osId });
    return { repetida: resultado.repetida, avisos: resultado.avisos };
  } catch (e) {
    if (opcoes.idCliente && violouUnico(e, "os_evento_id_cliente_uq")) {
      return { repetida: true, avisos: [] };
    }
    throw e;
  }
}

type Aplicador<T extends TipoAcao> = (c: Contexto, acao: Extract<Acao, { tipo: T }>) => Promise<void>;

const APLICAR: { [T in TipoAcao]: Aplicador<T> } = {
  async atribuir(c, acao) {
    if (acao.responsavelId === c.os.responsavelId) return;
    const novo = acao.responsavelId
      ? await usuarioDaEmpresa(c.tx, c.os.empresaId, acao.responsavelId)
      : null;
    const anterior = c.os.responsavelId
      ? await c.tx.query.usuario.findFirst({
          where: eq(schema.usuario.id, c.os.responsavelId),
          columns: { nome: true },
        })
      : null;
    await atualizar(c, { responsavelId: novo?.id ?? null });
    await evento(c, "atribuida", { de: anterior?.nome ?? null, para: novo?.nome ?? null });
    avisarResponsavel(c, novo?.id ?? null, "atribuida");
  },

  async agendar(c, acao) {
    const para = acao.agendadaPara;
    const tinha = c.os.agendadaPara;
    if (tinha && tinha.getTime() === para.getTime() && c.os.status === "agendada") return;
    const reagendando = Boolean(tinha);
    const motivo = reagendando
      ? exigirMotivo(acao.motivo, "Diga o motivo do reagendamento.")
      : acao.motivo?.trim() || null;
    await atualizar(c, { agendadaPara: para, status: "agendada" });
    await evento(c, reagendando ? "reagendada" : "agendada", {
      de: campoRelogio(tinha),
      para: campoRelogio(para),
      ...(motivo ? { motivo } : {}),
    });
    // O kit pode ter sido escolhido depois da OS aberta: o previsto nasce ao agendar, se ainda não tem.
    await garantirPrevisto(c.tx, c.os);
    avisarResponsavel(c, c.os.responsavelId, reagendando ? "reagendada" : "agendada", para);
  },

  async deslocamento(c) {
    await atualizar(c, {
      status: "em_deslocamento",
      responsavelId: c.os.responsavelId ?? c.ator.id,
    });
    await evento(c, "deslocamento");
  },

  async iniciar(c) {
    await atualizar(c, {
      status: "em_andamento",
      iniciadaEm: c.os.iniciadaEm ?? c.quando,
      responsavelId: c.os.responsavelId ?? c.ator.id,
    });
    await evento(c, "iniciada");
  },

  async pausar(c, acao) {
    const motivo = exigirMotivo(acao.motivo, "Diga por que o atendimento parou.");
    await atualizar(c, { status: "aguardando_peca" });
    await evento(c, "pausada", { motivo });
    // Peça não aparece sozinha: quem compra é o escritório.
    await avisarEscritorioDaOs(c.tx, c.os, {
      titulo: (cliente) => `OS ${numeroOs(c.os.numero)} esperando peça: ${cliente}`,
      texto: motivo,
      quemFez: c.ator.id,
    });
  },

  async retomar(c) {
    await atualizar(c, { status: "em_andamento" });
    await evento(c, "retomada");
  },

  async concluir(c, acao) {
    const itens = await c.tx.query.osChecklistItem.findMany({
      where: eq(schema.osChecklistItem.ordemServicoId, c.os.id),
      columns: { descricao: true, obrigatorio: true, concluido: true, agendar: true, observacao: true },
    });
    const pendentes = itens.filter((i) => i.obrigatorio && !i.concluido);
    if (pendentes.length) {
      const nomes = pendentes.slice(0, 3).map((i) => i.descricao).join("; ");
      throw new ErroOs(
        "checklist_incompleto",
        `${pendentes.length === 1 ? "Falta 1 item obrigatório" : `Faltam ${pendentes.length} itens obrigatórios`}: ${nomes}${pendentes.length > 3 ? "…" : "."}`,
        409,
      );
    }

    const laudo = acao.laudo?.trim().slice(0, 8000) || null;
    if (acao.resultado === "nao_resolvido" && !laudo) {
      throw new ErroOs("validacao", "Explique no laudo o que ficou pendente.");
    }

    const modelo = await c.tx.query.modeloOs.findFirst({
      where: and(eq(schema.modeloOs.empresaId, c.os.empresaId), eq(schema.modeloOs.tipo, c.os.tipo)),
    });
    if (modelo?.exigeAssinatura && acao.resultado === "resolvido") {
      const assinatura = await c.tx.query.osAnexo.findFirst({
        where: and(
          eq(schema.osAnexo.ordemServicoId, c.os.id),
          eq(schema.osAnexo.categoria, "assinatura"),
        ),
        columns: { id: true },
      });
      if (!assinatura) throw new ErroOs("falta_assinatura", "Falta a assinatura do cliente.", 409);
    }

    // Visita de volta: o responsável é conferido aqui, dentro da transação, para
    // a conclusão ser recusada por inteiro se ele não existir — a OS nova só é
    // aberta depois, quando a transação já fechou.
    const deixados = itens.filter((i) => i.agendar);
    // Reaberta e concluída de novo: a visita de volta da primeira vez continua valendo.
    const jaAberta = deixados.length ? await visitaDeVoltaDe(c.os.id, c.tx) : null;
    let faltaMarcar = false;
    if (jaAberta) {
      c.avisos.push(`A visita de volta já está aberta: ${numeroOs(jaAberta.numero)}.`);
    } else if (acao.agendamento && deixados.length) {
      const volta = acao.agendamento;
      const responsavel = await usuarioDaEmpresa(c.tx, c.os.empresaId, volta.responsavelId);
      const dia = diaDoRelogio(volta.dia);
      if (volta.dia && !dia) throw new ErroOs("validacao", "O dia da visita de volta é inválido.");
      const origem = c.os;
      const ator = c.ator;
      c.depois.push(async () => {
        try {
          await abrirVisitaDeVolta(ator, origem, responsavel.id, dia, deixados);
        } catch (e) {
          await avisarEscritorioDaOs(db, origem, {
            titulo: (cliente) => `Falta a visita de volta: ${cliente}`,
            texto: `A OS ${numeroOs(origem.numero)} foi concluída, mas a visita de volta não foi aberta. Marque pela tela da OS.`,
            quemFez: null,
          });
          throw e;
        }
      });
    } else if (deixados.length) {
      // Sem escolher quem volta, a conclusão passa — mas o escritório precisa
      // saber que ficou item para trás.
      faltaMarcar = true;
      c.avisos.push(`Ficaram ${deixados.length} itens para uma visita de volta; o escritório precisa agendar.`);
    }

    await atualizar(c, {
      status: "concluida",
      concluidaEm: c.quando,
      resultado: acao.resultado,
      laudo: laudo ?? c.os.laudo,
      assinaturaNome: acao.assinaturaNome?.trim().slice(0, 200) || c.os.assinaturaNome,
      relatorioToken: c.os.relatorioToken ?? novoTokenRelatorio(),
    });
    await evento(c, "concluida", { resultado: acao.resultado });

    const resolvido = acao.resultado === "resolvido";
    const ehVistoria = c.os.tipo === "vistoria";

    const numero = `OS ${numeroOs(c.os.numero)}`;
    if (!resolvido || faltaMarcar) {
      const ficou = faltaMarcar
        ? `Falta marcar a visita de volta para: ${deixados.map((i) => i.descricao).join("; ")}.`
        : null;
      await avisarEscritorioDaOs(c.tx, c.os, {
        titulo: (cliente) => (resolvido ? `Visita de volta a marcar: ${cliente}` : `${numero} não resolvida: ${cliente}`),
        texto: [resolvido ? null : laudo?.slice(0, 300), ficou].filter(Boolean).join(" "),
        quemFez: c.ator.id,
      });
    }
    // O próximo passo é do escritório, mas sem pressa: só o sino.
    const relatorioPronto = () =>
      avisarEscritorioDaOs(c.tx, c.os, {
        titulo: (cliente) => `${numero} concluída: ${cliente}`,
        texto: "O relatório está pronto para enviar ao cliente.",
        quemFez: c.ator.id,
        celular: false,
      });

    // O alerta que originou a OS está resolvido junto.
    if (resolvido) {
      await c.tx
        .update(schema.alerta)
        .set({ status: "resolvido", resolvidoEm: new Date() })
        .where(eq(schema.alerta.ordemServicoId, c.os.id));
    }

    if (!c.os.projetoId) {
      if (resolvido) await relatorioPronto();
      return;
    }

    /**
     * A vistoria anda a esteira mesmo "não resolvida". Ela é levantamento, não
     * conserto: o que faltou vira visita de volta e fica no laudo, e o dono
     * pediu que a vistoria concluída leve o projeto adiante sozinha. Instalação
     * não resolvida é obra pela metade, e essa continua parada.
     */
    if (!resolvido && !ehVistoria) return;

    if (ehVistoria) {
      await c.tx
        .update(schema.projeto)
        .set({
          vistoriaEm: relogioDe(c.quando),
          vistoriaPorId: c.os.responsavelId ?? c.ator.id,
          vistoriaObservacoes: sql`coalesce(${schema.projeto.vistoriaObservacoes}, ${laudo})`,
          atualizadoEm: new Date(),
        })
        .where(eq(schema.projeto.id, c.os.projetoId));
    }

    /**
     * A esteira anda sozinha — mas só se o projeto está parado na etapa que
     * esta OS cumpre. Projeto que já passou dela, ou ainda nem chegou, fica.
     *
     * A etapa vem do modelo da OS e, se ele estiver vazio, do tipo
     * (`ETAPA_DA_OS`). Vistoria concluída com o projeto ainda em "Aguardando OS
     * de vistoria" (OS aberta antes da etapa existir) atravessa as duas.
     */
    const alvo = modelo?.etapaSlug || ETAPA_DA_OS[c.os.tipo];
    let avancou = false;
    if (alvo) {
      const projetoId = c.os.projetoId;
      const pode = ehVistoria ? new Set([ETAPA_ESPERA_VISTORIA, alvo]) : new Set([alvo]);
      let nova: { nome: string } | null = null;
      for (let passo = 0; passo < 2; passo++) {
        const projeto = await c.tx.query.projeto.findFirst({
          where: eq(schema.projeto.id, projetoId),
          with: { etapa: { columns: { slug: true } } },
        });
        if (!projeto || projeto.situacao !== "em_andamento" || !pode.has(projeto.etapa.slug)) break;
        const andou = await moverNaEsteira({
          empresaId: c.os.empresaId,
          projetoId,
          direcao: "avancar",
          usuarioId: c.ator.id,
          deEtapaId: projeto.etapaId,
          observacao: `Automático: ${numeroOs(c.os.numero)} concluída.`,
          tx: c.tx,
        });
        if (!andou) break;
        nova = andou;
        if (andou.slug === alvo) continue; // saiu da espera e caiu na etapa da OS: anda mais uma
        break;
      }
      if (nova) {
        avancou = true;
        await evento(c, "esteira", { etapa: nova.nome, projetoId }, true);
        c.avisos.push(`O projeto avançou para "${nova.nome}".`);
        if (!resolvido) c.avisos.push("A vistoria foi concluída como não resolvida: confira o laudo antes de seguir.");
      }
    }

    // O projeto que andou já avisou quem cuida da etapa nova.
    if (resolvido && !avancou) await relatorioPronto();

    // Chegando na etapa de documentos com tudo já na pasta, anda de novo.
    const empresaId = c.os.empresaId;
    const projetoId = c.os.projetoId;
    const quem = c.ator.origem === "sistema" ? null : c.ator.id;

    // O telhado e a UC que o técnico respondeu vão para o projeto e o cadastro
    // (só em campo vazio). Falhar aqui não pode desfazer a conclusão da OS.
    if (ehVistoria) {
      c.depois.push(async () => {
        await aproveitarVistoria(empresaId, projetoId).catch((e) =>
          console.error("[os] aproveitar a vistoria falhou:", e),
        );
      });
    }
    c.depois.push(async () => {
      await avancarPorDocumentos(empresaId, projetoId, quem).catch((e) =>
        console.error("[os] avanço por documentos falhou:", e),
      );
    });
  },

  async nao_atendida(c, acao) {
    const motivo = exigirMotivo(acao.motivo, "Diga por que não foi possível atender.");
    await atualizar(c, { status: "aberta", agendadaPara: null });
    await evento(c, "nao_atendida", { motivo, agendadaPara: campoRelogio(c.os.agendadaPara) });
    await avisarEscritorioDaOs(c.tx, c.os, {
      titulo: (cliente) => `OS ${numeroOs(c.os.numero)} não atendida: ${cliente}`,
      texto: `${motivo.replace(/[.\s]+$/, "")}. Marque outro dia.`,
      quemFez: c.ator.id,
    });
  },

  async cancelar(c, acao) {
    const motivo = exigirMotivo(acao.motivo, "Diga o motivo do cancelamento.");
    await atualizar(c, { status: "cancelada", canceladaEm: new Date() });
    await evento(c, "cancelada", { motivo });
    avisarResponsavel(c, c.os.responsavelId, "cancelada");
    // O material registrado nesta OS volta para o estoque (estorno no livro).
    if (await sincronizarBaixa(c.tx, { ...c.os, status: "cancelada" }, c.ator)) {
      c.avisos.push("O material registrado nesta OS voltou para o estoque.");
    }
    // O alerta volta a ficar em aberto, para alguém abrir outra OS se precisar.
    await c.tx
      .update(schema.alerta)
      .set({ ordemServicoId: null, status: "aberto" })
      .where(
        and(eq(schema.alerta.ordemServicoId, c.os.id), eq(schema.alerta.status, "reconhecido")),
      );
  },

  async reabrir(c, acao) {
    const motivo = exigirMotivo(acao.motivo, "Diga por que a OS está sendo reaberta.");
    await atualizar(c, {
      status: "aberta",
      concluidaEm: null,
      canceladaEm: null,
      resultado: null,
    });
    await evento(c, "reaberta", { motivo, estava: c.os.status });
    // Reabrir uma cancelada tira de novo do estoque o material que ela tinha.
    if (await sincronizarBaixa(c.tx, { ...c.os, status: "aberta" }, c.ator)) {
      c.avisos.push("O material desta OS saiu de novo do estoque.");
    }
  },

  async editar(c, acao) {
    const campos: Partial<typeof schema.ordemServico.$inferInsert> = {};
    const mudou: string[] = [];

    if (acao.descricao !== undefined) {
      const d = acao.descricao.trim();
      if (!d) throw new ErroOs("validacao", "A descrição não pode ficar vazia.");
      if (d !== c.os.descricao) {
        campos.descricao = d.slice(0, 4000);
        mudou.push("descrição");
      }
    }
    if (acao.prioridade && acao.prioridade !== c.os.prioridade) {
      campos.prioridade = acao.prioridade;
      mudou.push("prioridade");
    }
    if (acao.usinaId !== undefined && acao.usinaId !== c.os.usinaId) {
      if (acao.usinaId) {
        const usina = await c.tx.query.usina.findFirst({
          where: and(eq(schema.usina.id, acao.usinaId), eq(schema.usina.empresaId, c.os.empresaId)),
          columns: { clienteId: true },
        });
        if (!usina || (usina.clienteId && usina.clienteId !== c.os.clienteId)) {
          throw new ErroOs("validacao", "Essa usina não é deste cliente.");
        }
      }
      campos.usinaId = acao.usinaId;
      mudou.push("usina");
    }
    if (acao.projetoId !== undefined && acao.projetoId !== c.os.projetoId) {
      if (acao.projetoId) {
        const projeto = await c.tx.query.projeto.findFirst({
          where: and(eq(schema.projeto.id, acao.projetoId), eq(schema.projeto.empresaId, c.os.empresaId)),
          columns: { clienteId: true },
        });
        if (!projeto || projeto.clienteId !== c.os.clienteId) {
          throw new ErroOs("validacao", "Esse projeto não é deste cliente.");
        }
      }
      campos.projetoId = acao.projetoId;
      mudou.push("projeto");
    }
    if (acao.prazoSla !== undefined && acao.prazoSla?.getTime() !== c.os.prazoSla?.getTime()) {
      campos.prazoSla = acao.prazoSla;
      mudou.push("prazo");
    }

    if (!mudou.length) return;
    await atualizar(c, campos);
    await evento(c, "editada", { campos: mudou });
  },
};

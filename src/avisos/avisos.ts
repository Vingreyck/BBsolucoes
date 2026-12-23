import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";

import { db, schema } from "@/db";
import { numeroOs } from "@/os/tipos";

import { pedidoDaOs, quemAvisar, textoDaEtapa, type Pessoa, type TipoAviso } from "./regras";

/**
 * Gravar e ler os avisos. A regra (para quem, com que palavras) mora em
 * `regras.ts`; o envio para o celular, em `despacho.ts`.
 *
 * Um aviso nunca derruba o trabalho que o gerou: a gravação roda num ponto de
 * salvamento da mesma transação. Se falhar, desfaz só o aviso, vai para o log, e
 * a OS concluída continua concluída.
 */

type Transacao = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Executor = Transacao | typeof db;

/** Quanto o push espera, para juntar o que acontece em seguida no mesmo clique. */
const ESPERA_MS = 20_000;

export interface NovoAviso {
  usuarioId: string;
  tipo: TipoAviso;
  titulo: string;
  texto?: string;
  /** Caminho dentro do site. */
  link?: string | null;
  projetoId?: string | null;
  ordemServicoId?: string | null;
  /** O mesmo acontecimento, com a mesma chave, não repete para a mesma pessoa. */
  chave?: string | null;
  /** Toca o celular também? `true` espera uns segundos; um número diz quantos ms esperar. */
  celular?: boolean | number;
}

/** O erro do Drizzle traz os valores na mensagem; no log basta o motivo do Postgres. */
function causa(e: unknown): string {
  const c = (e as { cause?: unknown })?.cause;
  return c instanceof Error ? c.message : e instanceof Error ? e.message.split("\nparams:")[0] : String(e);
}

/** O ponto de salvamento: um erro aqui dentro desfaz só o aviso, e vai para o log. */
async function semDerrubar(ex: Executor, oque: string, fazer: (t: Executor) => Promise<void>): Promise<void> {
  try {
    await ex.transaction(fazer);
  } catch (e) {
    console.error(`[avisos] ${oque} não virou aviso:`, causa(e));
  }
}

interface OpcoesAviso {
  /** `atualizar`: a mesma chave volta a ficar não lida, com o texto novo. */
  repetido?: "ignorar" | "atualizar";
  /** Quem fez o que gerou o aviso: não é avisado do que acabou de fazer. */
  menos?: string | null;
}

async function gravar(t: Executor, empresaId: string, avisos: NovoAviso[], repetido: OpcoesAviso["repetido"]): Promise<void> {
  if (!avisos.length) return;
  const agora = Date.now();
  const inserir = t.insert(schema.aviso).values(
    avisos.map((a) => ({
      empresaId,
      usuarioId: a.usuarioId,
      tipo: a.tipo,
      titulo: a.titulo.slice(0, 200),
      texto: (a.texto ?? "").slice(0, 600),
      link: a.link ?? null,
      projetoId: a.projetoId ?? null,
      ordemServicoId: a.ordemServicoId ?? null,
      chave: a.chave?.slice(0, 160) ?? null,
      pushApos: a.celular ? new Date(agora + (a.celular === true ? ESPERA_MS : a.celular)) : null,
    })),
  );
  if (repetido !== "atualizar") {
    await inserir.onConflictDoNothing();
    return;
  }
  await inserir.onConflictDoUpdate({
    target: [schema.aviso.usuarioId, schema.aviso.chave],
    targetWhere: sql`chave is not null`,
    set: {
      titulo: sql`excluded.titulo`,
      texto: sql`excluded.texto`,
      link: sql`excluded.link`,
      pushApos: sql`excluded.push_apos`,
      pushEm: null,
      lidoEm: null,
      criadoEm: new Date(agora),
    },
  });
}

/** Todos que podem receber aviso: conta ativa e já aprovada. */
async function equipeAtiva(ex: Executor, empresaId: string): Promise<Pessoa[]> {
  return ex
    .select({ id: schema.usuario.id, papel: schema.usuario.papel })
    .from(schema.usuario)
    .where(
      and(eq(schema.usuario.empresaId, empresaId), eq(schema.usuario.ativo, true), isNotNull(schema.usuario.aprovadoEm)),
    );
}

export type AvisoParaVarios = Omit<NovoAviso, "usuarioId">;

/** Estas pessoas; se nenhuma está ativa, os administradores: aviso sem dono é trabalho parado. */
async function paraPessoas(
  t: Executor,
  empresaId: string,
  pessoas: (string | null | undefined)[],
  aviso: AvisoParaVarios,
  opcoes: OpcoesAviso,
): Promise<void> {
  const equipe = await equipeAtiva(t, empresaId);
  const pedidas = new Set(pessoas);
  let para = equipe.filter((p) => pedidas.has(p.id));
  if (!para.length) para = equipe.filter((p) => p.papel === "adm");
  await gravar(
    t,
    empresaId,
    para.filter((p) => p.id !== opcoes.menos).map((p) => ({ ...aviso, usuarioId: p.id })),
    opcoes.repetido,
  );
}

export async function avisarPessoas(
  ex: Executor,
  empresaId: string,
  pessoas: (string | null | undefined)[],
  aviso: AvisoParaVarios,
  opcoes: OpcoesAviso = {},
): Promise<void> {
  await semDerrubar(ex, `"${aviso.titulo}"`, (t) => paraPessoas(t, empresaId, pessoas, aviso, opcoes));
}

/** Avisa todos de uma ou mais funções (os administradores, quem cuida do estoque). */
export async function avisarFuncoes(
  ex: Executor,
  empresaId: string,
  papeis: string[],
  aviso: AvisoParaVarios,
  opcoes: OpcoesAviso = {},
): Promise<void> {
  await semDerrubar(ex, `"${aviso.titulo}"`, async (t) => {
    const equipe = await equipeAtiva(t, empresaId);
    const para = equipe.filter((p) => papeis.includes(p.papel) && p.id !== opcoes.menos);
    await gravar(
      t,
      empresaId,
      para.map((p) => ({ ...aviso, usuarioId: p.id })),
      opcoes.repetido,
    );
  });
}

const OS_ABERTAS = ["aberta", "agendada", "em_deslocamento", "em_andamento", "aguardando_peca"] as const;

/**
 * O projeto chegou numa etapa: avisa quem cuida dela. Chamado por
 * `moverNaEsteira`, então vale para todo jeito de o projeto andar — seta da
 * tela, OS, documento, Energisa.
 *
 * O aviso da etapa anterior é dado como lido. O sino mostra o trabalho de agora,
 * e o projeto que atravessa duas etapas num clique só avisa da última.
 */
export async function avisarEtapa(
  ex: Executor,
  d: {
    empresaId: string;
    projeto: { id: string; clienteId: string; responsavelId: string | null };
    eventoId: string;
    etapa: { slug: string; nome: string; papelResponsavel: string | null };
    direcao: "avancar" | "voltar";
    quemMoveu: string | null;
    observacao: string | null;
    tambem?: string[];
  },
): Promise<void> {
  await semDerrubar(ex, `a chegada do projeto ${d.projeto.id} em ${d.etapa.slug}`, async (t) => {
    await t
      .update(schema.aviso)
      .set({ lidoEm: new Date() })
      .where(and(eq(schema.aviso.projetoId, d.projeto.id), eq(schema.aviso.tipo, "etapa"), isNull(schema.aviso.lidoEm)));

    const cliente = await t.query.cliente.findFirst({
      where: eq(schema.cliente.id, d.projeto.clienteId),
      columns: { nome: true },
    });
    const deTecnico = d.etapa.papelResponsavel === "tecnico";
    const os = deTecnico
      ? await t.query.ordemServico.findFirst({
          where: and(
            eq(schema.ordemServico.projetoId, d.projeto.id),
            eq(schema.ordemServico.tipo, d.etapa.slug === "execucao" ? "instalacao" : "vistoria"),
            inArray(schema.ordemServico.status, [...OS_ABERTAS]),
          ),
          columns: { numero: true, responsavelId: true },
          orderBy: desc(schema.ordemServico.criadoEm),
        })
      : null;
    const para = quemAvisar({
      papel: d.etapa.papelResponsavel,
      equipe: await equipeAtiva(t, d.empresaId),
      responsavelId: d.projeto.responsavelId,
      quemMoveu: d.quemMoveu,
      tambem: d.tambem,
      os,
    });
    const aviso: AvisoParaVarios = {
      tipo: "etapa",
      ...textoDaEtapa({
        cliente: cliente?.nome ?? "Projeto",
        etapa: d.etapa,
        direcao: d.direcao,
        observacao: d.observacao,
        pedido: deTecnico
          ? pedidoDaOs(d.etapa.slug, os ? { numero: `OS ${numeroOs(os.numero)}`, temTecnico: Boolean(os.responsavelId) } : null)
          : null,
      }),
      link: `/projeto/${d.projeto.id}`,
      projetoId: d.projeto.id,
      chave: `etapa:${d.eventoId}`,
    };
    await gravar(
      t,
      d.empresaId,
      [
        ...para.celular.map((usuarioId) => ({ ...aviso, usuarioId, celular: true })),
        ...para.sino.map((usuarioId) => ({ ...aviso, usuarioId })),
      ],
      "ignorar",
    );
  });
}

/** O que aconteceu na OS e o escritório precisa saber: vai para quem abriu e para o dono da venda. */
export async function avisarEscritorioDaOs(
  ex: Executor,
  os: { id: string; empresaId: string; numero: number; abertaPorId: string | null; projetoId: string | null; clienteId: string },
  aviso: {
    titulo: (cliente: string) => string;
    texto: string;
    /** Quem fez a ação não é avisado dela. */
    quemFez: string | null;
    /** Falso = só o sino: é bom saber, mas ninguém precisa largar o que faz. */
    celular?: boolean;
  },
): Promise<void> {
  await semDerrubar(ex, `a OS ${numeroOs(os.numero)}`, async (t) => {
    const cliente = await t.query.cliente.findFirst({ where: eq(schema.cliente.id, os.clienteId), columns: { nome: true } });
    const projeto = os.projetoId
      ? await t.query.projeto.findFirst({ where: eq(schema.projeto.id, os.projetoId), columns: { responsavelId: true } })
      : null;
    await paraPessoas(
      t,
      os.empresaId,
      [os.abertaPorId, projeto?.responsavelId],
      {
        tipo: "os",
        titulo: aviso.titulo(cliente?.nome ?? "cliente"),
        texto: aviso.texto,
        link: `/os/${os.id}`,
        ordemServicoId: os.id,
        projetoId: os.projetoId,
        celular: aviso.celular ?? true,
      },
      { menos: aviso.quemFez },
    );
  });
}

// --------------------------------------------------------------------- leitura

export interface AvisoNaTela {
  id: string;
  tipo: string;
  titulo: string;
  texto: string;
  link: string | null;
  lido: boolean;
  criadoEm: Date;
}

export async function contarNaoLidos(usuarioId: string): Promise<number> {
  const [linha] = await db
    .select({ n: count() })
    .from(schema.aviso)
    .where(and(eq(schema.aviso.usuarioId, usuarioId), isNull(schema.aviso.lidoEm)));
  return Number(linha?.n ?? 0);
}

/** Uma página da lista: os não lidos primeiro, os mais novos na frente. */
export async function listarAvisos(
  usuarioId: string,
  opcoes: { soNaoLidos?: boolean; pagina?: number; porPagina: number },
): Promise<{ itens: AvisoNaTela[]; total: number }> {
  const { aviso } = schema;
  const onde = and(eq(aviso.usuarioId, usuarioId), ...(opcoes.soNaoLidos ? [isNull(aviso.lidoEm)] : []));
  const [linhas, [conta]] = await Promise.all([
    db
      .select({
        id: aviso.id,
        tipo: aviso.tipo,
        titulo: aviso.titulo,
        texto: aviso.texto,
        link: aviso.link,
        lidoEm: aviso.lidoEm,
        criadoEm: aviso.criadoEm,
      })
      .from(aviso)
      .where(onde)
      .orderBy(asc(sql`(${aviso.lidoEm} is not null)`), desc(aviso.criadoEm), asc(aviso.id))
      .limit(opcoes.porPagina)
      .offset(((opcoes.pagina ?? 1) - 1) * opcoes.porPagina),
    db.select({ n: count() }).from(aviso).where(onde),
  ]);
  return {
    itens: linhas.map(({ lidoEm, ...a }) => ({ ...a, lido: lidoEm !== null })),
    total: Number(conta?.n ?? 0),
  };
}

/** Marca como lido e devolve para onde ir. Nulo se o aviso não é desta pessoa. */
export async function abrirAviso(usuarioId: string, id: string): Promise<{ link: string | null } | null> {
  const [linha] = await db
    .update(schema.aviso)
    .set({ lidoEm: sql`coalesce(${schema.aviso.lidoEm}, now())` })
    .where(and(eq(schema.aviso.id, id), eq(schema.aviso.usuarioId, usuarioId)))
    .returning({ link: schema.aviso.link });
  return linha ?? null;
}

export async function marcarTodosLidos(usuarioId: string): Promise<void> {
  await db
    .update(schema.aviso)
    .set({ lidoEm: new Date() })
    .where(and(eq(schema.aviso.usuarioId, usuarioId), isNull(schema.aviso.lidoEm)));
}

/** Lido há dois meses, ou esquecido há quatro: sai da tabela. Chamado pela rotina do dia. */
export async function limparAvisosAntigos(agora = new Date()): Promise<number> {
  const antes = (dias: number) => new Date(agora.getTime() - dias * 86_400_000);
  const { aviso } = schema;
  const apagados = await db
    .delete(aviso)
    .where(
      or(
        and(isNotNull(aviso.lidoEm), lt(aviso.criadoEm, antes(60))),
        lt(aviso.criadoEm, antes(120)),
        // Conta desativada não lê mais nada.
        and(
          lt(aviso.criadoEm, antes(30)),
          sql`${aviso.usuarioId} in (select id from usuario where not ativo)`,
        ),
      ),
    )
    .returning({ id: aviso.id });
  return apagados.length;
}

/**
 * O assunto se resolveu (o portal voltou a coletar, o pedido de acesso foi
 * liberado): o aviso sai do sino de todo mundo, sem ninguém precisar abrir.
 *
 * `menos` poupa uma chave: o aviso de hoje toma o lugar do de ontem.
 */
export async function assuntoResolvido(ex: Executor, empresaId: string, prefixoDaChave: string, menos?: string): Promise<void> {
  await semDerrubar(ex, `o fim de "${prefixoDaChave}"`, async (t) => {
    await t
      .update(schema.aviso)
      .set({ lidoEm: new Date() })
      .where(
        and(
          eq(schema.aviso.empresaId, empresaId),
          isNull(schema.aviso.lidoEm),
          sql`starts_with(${schema.aviso.chave}, ${prefixoDaChave})`,
          menos ? ne(schema.aviso.chave, menos) : undefined,
        ),
      );
  });
}

import { and, count, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { tiposDoPapel } from "@/auth/permissao";
import { assuntoResolvido, avisarFuncoes, avisarPessoas } from "@/avisos/avisos";
import { FABRICANTE_ROTULO } from "@/collectors/rotulos";
import { db, schema } from "@/db";
import { formatarInstante, inicioDaSemana, relogioDe } from "@/os/relogio";
import { avancarPorDocumentos, ETAPAS_DE_DOCUMENTO, situacaoDosDocumentos } from "@/projeto/automatico";
import type { Verificacao } from "@/sistema/saude";
import { contasQueColetam } from "@/sistema/vigia";

import { fatosDoDia } from "./fatos";
import { avisoDoServidor, HORAS_SEM_LEITURA, horasUteis, itensDoDia, noExpediente, portalParado, resumoDaManha } from "./regras";

/**
 * A rotina do dia: roda no fim de cada rodada do coletor, de hora em hora
 * (`atualizar.ts`), e cada passo decide se é a hora dele.
 *
 * 1. Vigia: portal que parou de coletar, leitura da concessionária parada,
 *    cópia de segurança, disco e a chave que faz o celular tocar. Um aviso por
 *    problema, que sai do sino sozinho quando se resolve.
 * 2. Confere os documentos de novo: o projeto com a papelada completa que ficou
 *    para trás por um erro no envio anda aqui.
 * 3. De manhã, o dia de cada um: um aviso só, com o que espera por aquela pessoa.
 *
 * Um passo que falha não segura os outros. Com `simular`, nada é gravado: só se
 * conta o que seria feito.
 */

export interface RelatoDaRotina {
  feito: string[];
  falhas: string[];
}

interface Contexto {
  empresaId: string;
  agora: Date;
  simular: boolean;
}

export async function rotinaDaEmpresa(
  empresaId: string,
  servidor: Verificacao[],
  opcoes: { agora?: Date; simular?: boolean } = {},
): Promise<RelatoDaRotina> {
  const c: Contexto = { empresaId, agora: opcoes.agora ?? new Date(), simular: opcoes.simular ?? false };
  const relato: RelatoDaRotina = { feito: [], falhas: [] };
  const passos: [string, () => Promise<string[]>][] = [
    ["vigia dos portais", () => vigiarPortais(c)],
    ["leitura da concessionária", () => vigiarLeitura(c)],
    ["servidor", () => vigiarServidor(c, servidor)],
    ["documentos completos", () => conferirDocumentos(c)],
    ["o dia de cada um", () => resumosDaManha(c)],
  ];
  for (const [nome, fazer] of passos) {
    try {
      relato.feito.push(...(await fazer()));
    } catch (e) {
      // O erro do Drizzle traz os valores da consulta: no log basta o motivo.
      const causa = (e as { cause?: unknown })?.cause;
      const motivo = causa instanceof Error ? causa.message : e instanceof Error ? e.message.split("\nparams:")[0] : String(e);
      relato.falhas.push(`${nome}: ${motivo}`);
    }
  }
  return relato;
}

const diaDoRelogio = (relogio: Date) => relogio.toISOString().slice(0, 10);
/** "21/12 às 08:20". */
const diaEHora = (d: Date) => formatarInstante(d, false).replace(" ", " às ");

// ------------------------------------------------------------------ a vigia

async function vigiarPortais({ empresaId, agora, simular }: Contexto): Promise<string[]> {
  const feito: string[] = [];
  for (const conta of await contasQueColetam(empresaId)) {
    const assunto = `coleta:${conta.id}:`;
    if (!portalParado(conta.ultimaColetaEm ?? conta.criadoEm, agora)) {
      if (!simular) await assuntoResolvido(db, empresaId, assunto);
      continue;
    }
    const portal = FABRICANTE_ROTULO[conta.fabricante] ?? conta.fabricante;
    const titulo = `${portal}: as usinas pararam de ser lidas`;
    feito.push(titulo);
    if (simular) continue;
    const chave = `${assunto}${conta.ultimaColetaEm?.toISOString() ?? "nunca"}`;
    await assuntoResolvido(db, empresaId, assunto, chave);
    await avisarFuncoes(db, empresaId, ["adm"], {
      tipo: "coleta",
      titulo,
      texto:
        (conta.ultimaColetaEm
          ? `A última leitura foi em ${diaEHora(conta.ultimaColetaEm)}. `
          : "A conta foi cadastrada e nunca leu nada. ") + "Até voltar, usina parada desta conta não vira alerta.",
      link: "/coleta",
      chave,
      celular: true,
    });
  }
  return feito;
}

const LEITURA = "energisa-leitura:";
/** As etapas em que a resposta da concessionária é o que faz o projeto andar. */
const ESPERANDO_CONCESSIONARIA = ["aprovacao_concessionaria", "pedido_vistoria"];

/**
 * A extensão do Chrome lê o portal da Energisa enquanto a aba estiver aberta.
 * Fechou a aba, ou o portal saiu da conta, e a aprovação de um projeto passa
 * dias sem ninguém saber. Só avisa em horário de trabalho, quando há projeto
 * esperando, e se alguma vez já leu.
 */
async function vigiarLeitura({ empresaId, agora, simular }: Contexto): Promise<string[]> {
  const leitura = await db.query.roboEnergisa.findFirst({
    where: eq(schema.roboEnergisa.empresaId, empresaId),
    columns: { ultimaLeituraEm: true, estado: true },
  });
  if (!leitura?.ultimaLeituraEm) return [];
  if (horasUteis(leitura.ultimaLeituraEm, agora) <= HORAS_SEM_LEITURA) {
    if (!simular) await assuntoResolvido(db, empresaId, LEITURA);
    return [];
  }
  if (!noExpediente(agora)) return [];
  const [linha] = await db
    .select({ n: count() })
    .from(schema.projeto)
    .innerJoin(schema.etapa, eq(schema.etapa.id, schema.projeto.etapaId))
    .where(
      and(
        eq(schema.projeto.empresaId, empresaId),
        eq(schema.projeto.situacao, "em_andamento"),
        inArray(schema.etapa.slug, ESPERANDO_CONCESSIONARIA),
      ),
    );
  const esperando = Number(linha?.n ?? 0);
  if (!esperando) return [];

  const titulo = `O portal da Energisa não é lido desde ${diaEHora(leitura.ultimaLeituraEm)}`;
  if (!simular) {
    const chave = `${LEITURA}${leitura.ultimaLeituraEm.toISOString()}`;
    await assuntoResolvido(db, empresaId, LEITURA, chave);
    await avisarFuncoes(db, empresaId, ["engenheiro", "adm"], {
      tipo: "coleta",
      titulo,
      texto:
        `${esperando === 1 ? "1 projeto espera" : `${esperando} projetos esperam`} resposta de lá. ` +
        (leitura.estado === "desconectado"
          ? "O portal saiu da conta: entre de novo no Chrome, e a leitura volta sozinha."
          : "Abra o portal no Chrome que tem a extensão, e a leitura volta sozinha."),
      link: "/energisa",
      chave,
      celular: true,
    });
  }
  return [titulo];
}

/** Um aviso por dia enquanto durar. O que nunca foi configurado é escolha: lembra uma vez por semana. */
async function vigiarServidor({ empresaId, agora, simular }: Contexto, servidor: Verificacao[]): Promise<string[]> {
  const relogio = relogioDe(agora);
  const feito: string[] = [];
  for (const v of servidor) {
    const assunto = `servidor:${v.nome}:`;
    if (v.ok) {
      if (!simular) await assuntoResolvido(db, empresaId, assunto);
      continue;
    }
    const { titulo, texto } = avisoDoServidor(v);
    feito.push(`${titulo} (${v.detalhe})`);
    if (simular) continue;
    const chave = `${assunto}${diaDoRelogio(v.detalhe.startsWith("não configurado") ? inicioDaSemana(relogio) : relogio)}`;
    await assuntoResolvido(db, empresaId, assunto, chave);
    await avisarFuncoes(db, empresaId, ["adm"], {
      tipo: "coleta",
      titulo,
      texto,
      link: "/coleta",
      chave,
      // Uma etapa que falhou (o portal recusou por excesso de consultas) costuma voltar sozinha: só o sino.
      celular: v.nome !== "coletor",
    });
  }
  return feito;
}

// -------------------------------------------------------- documentos completos

/** Uma leva de cada vez: se a regra mudar e muita coisa ficar pronta junto, não toca trinta celulares de uma vez. */
const POR_RODADA = 5;

async function conferirDocumentos({ empresaId, simular }: Contexto): Promise<string[]> {
  const { projeto, etapa, cliente, projetoEvento } = schema;
  const candidatos = await db
    .select({
      id: projeto.id,
      clienteId: projeto.clienteId,
      protocoloConcessionaria: projeto.protocoloConcessionaria,
      cliente: cliente.nome,
      etapa: { slug: etapa.slug, ordem: etapa.ordem },
    })
    .from(projeto)
    .innerJoin(etapa, eq(etapa.id, projeto.etapaId))
    .innerJoin(cliente, eq(cliente.id, projeto.clienteId))
    .where(
      and(
        eq(projeto.empresaId, empresaId),
        eq(projeto.situacao, "em_andamento"),
        inArray(etapa.slug, [...ETAPAS_DE_DOCUMENTO]),
      ),
    );
  if (!candidatos.length) return [];
  const situacao = await situacaoDosDocumentos(empresaId, candidatos);
  const prontos = candidatos.filter((p) => situacao.get(p.id)?.pronto);
  if (!prontos.length) return [];

  // Quem voltou o projeto quis ele ali, com a papelada completa e tudo: a rotina não desfaz.
  const de = alias(etapa, "de");
  const para = alias(etapa, "para");
  const ultimos = await db
    .selectDistinctOn([projetoEvento.projetoId], { projetoId: projetoEvento.projetoId, de: de.ordem, para: para.ordem })
    .from(projetoEvento)
    .leftJoin(de, eq(de.id, projetoEvento.etapaDeId))
    .innerJoin(para, eq(para.id, projetoEvento.etapaParaId))
    .where(
      inArray(
        projetoEvento.projetoId,
        prontos.map((p) => p.id),
      ),
    )
    .orderBy(projetoEvento.projetoId, desc(projetoEvento.ocorridoEm));
  const voltaram = new Set(ultimos.filter((u) => u.de !== null && u.de > u.para).map((u) => u.projetoId));

  const feito: string[] = [];
  for (const p of prontos.filter((x) => !voltaram.has(x.id)).slice(0, POR_RODADA)) {
    const chegou = simular ? "a próxima etapa" : await avancarPorDocumentos(empresaId, p.id, null);
    if (chegou) feito.push(`${p.cliente} foi para ${chegou}: a papelada está completa`);
  }
  return feito;
}

// ------------------------------------------------------------ o dia de cada um

const RESUMO = "resumo:";

async function resumosDaManha({ empresaId, agora, simular }: Contexto): Promise<string[]> {
  const relogio = relogioDe(agora);
  const hora = relogio.getUTCHours();
  if (hora < 6 || hora >= 12) return [];
  const chave = `${RESUMO}${diaDoRelogio(relogio)}`;

  const [pessoas, jaTem] = await Promise.all([
    db
      .select({ id: schema.usuario.id, nome: schema.usuario.nome, papel: schema.usuario.papel })
      .from(schema.usuario)
      .where(
        and(eq(schema.usuario.empresaId, empresaId), eq(schema.usuario.ativo, true), isNotNull(schema.usuario.aprovadoEm)),
      ),
    db
      .select({ usuarioId: schema.aviso.usuarioId })
      .from(schema.aviso)
      .where(and(eq(schema.aviso.empresaId, empresaId), eq(schema.aviso.chave, chave))),
  ]);
  const prontos = new Set(jaTem.map((a) => a.usuarioId));
  const faltam = pessoas.filter((p) => !prontos.has(p.id));
  if (!faltam.length) return [];

  const fatos = await fatosDoDia(empresaId, new Set(faltam.map((p) => p.papel)), agora);
  const documentos = new Map<string, Set<string>>();
  for (const { papel } of faltam) if (!documentos.has(papel)) documentos.set(papel, await tiposDoPapel(empresaId, papel));

  // O resumo de ontem que ninguém abriu não serve mais.
  if (!simular) await assuntoResolvido(db, empresaId, RESUMO, chave);
  const feito: string[] = [];
  for (const p of faltam) {
    const resumo = resumoDaManha(itensDoDia({ id: p.id, papel: p.papel, documentos: documentos.get(p.papel)! }, fatos), agora);
    if (!resumo) continue;
    if (!simular) await avisarPessoas(db, empresaId, [p.id], { tipo: "resumo", ...resumo, chave, celular: true });
    feito.push(`${p.nome}: ${resumo.texto}`);
  }
  return feito;
}

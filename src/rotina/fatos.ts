import { and, count, desc, eq, inArray, isNotNull, isNull, min } from "drizzle-orm";

import { tiposDoPapel } from "@/auth/permissao";
import { db, schema } from "@/db";
import { numeroWhatsapp } from "@/documentos/cobranca";
import { filaDeCobranca } from "@/documentos/fila-cobranca";
import { novidadesDaEnergisa } from "@/energisa/novidades";
import { diaDe, PRAZO_DO_FORNECEDOR, preverFalta } from "@/estoque/analise";
import { quantidadeLegivel } from "@/estoque/regras";
import { demandaDasOsAbertas, osSemMaterial } from "@/estoque/relatorios";
import { avisosDaVisita } from "@/os/aviso-cliente";

import {
  itensDoDia,
  type EstoqueDoDia,
  type FatosDoDia,
  type ItemDoDia,
  type OrdemDoDia,
  type PapelParaConferir,
  type ProjetoDoDia,
  type PropostaSemResposta,
} from "./regras";

/**
 * O que há para fazer hoje, lido do banco de uma vez. Quem decide o que cada
 * pessoa vê é `regras.ts`; aqui só se busca. Nada aqui grava.
 *
 * `papeis` são as funções que vão olhar: o Início pede só a da pessoa e não paga
 * a conta das outras (a previsão do estoque é a mais pesada); a rotina pede todas.
 */

const OS_ABERTAS = ["aberta", "agendada", "em_deslocamento", "em_andamento", "aguardando_peca"] as const;

export async function fatosDoDia(empresaId: string, papeis: Iterable<string>, agora = new Date()): Promise<FatosDoDia> {
  const veem = new Set(papeis);
  const algum = (...quais: string[]) => quais.some((p) => veem.has(p));
  const escritorio = algum("adm", "vendedor", "engenheiro");

  const equipe = await db
    .select({ id: schema.usuario.id, papel: schema.usuario.papel })
    .from(schema.usuario)
    .where(and(eq(schema.usuario.empresaId, empresaId), eq(schema.usuario.ativo, true), isNotNull(schema.usuario.aprovadoEm)));
  const funcoes = new Set<string>(equipe.map((p) => p.papel));

  const [ordens, projetos, propostas, conferir, fila, energisa, criticas, pedidosDeAcesso, estoque, semMaterial] = await Promise.all([
    [...veem].some((p) => p !== "estoque") ? ordensAbertas(empresaId) : [],
    escritorio ? projetosAndando(empresaId) : [],
    escritorio ? propostasNoAr(empresaId) : [],
    escritorio ? papeisParaConferir(empresaId) : [],
    escritorio ? filaDeCobranca(empresaId) : [],
    algum("adm", "engenheiro") ? novidadesDaEnergisa(empresaId) : null,
    algum("adm", "engenheiro") ? usinasComAlertaCritico(empresaId) : [],
    algum("adm") ? pedidosEsperando(empresaId) : 0,
    // O administrador só cuida do estoque quando não há estoquista.
    algum("estoque") || (algum("adm") && !funcoes.has("estoque")) ? estoqueDeHoje(empresaId, diaDe(agora)) : null,
    algum("adm", "engenheiro") ? osSemMaterial(empresaId, diaDe(agora)) : [],
  ]);

  const donoDe = new Map(projetos.map((p) => [p.id, p.donoId]));
  return {
    agora,
    ativos: new Set(equipe.map((p) => p.id)),
    papeis: funcoes,
    ordens,
    projetos,
    propostas,
    conferir,
    devendo: fila.map((l) => ({
      projetoId: l.projetoId,
      cliente: l.cliente,
      donoId: donoDe.get(l.projetoId) ?? null,
      tipos: l.tipos,
      etapaDesde: l.etapaDesde,
      cobradoEm: l.ultimaCobranca?.quando ?? null,
      semWhatsapp: !l.whatsapp,
    })),
    aprovados: (energisa?.novidades ?? []).filter((n) => n.precisaOs).map((n) => ({ projetoId: n.projetoId, cliente: n.cliente, desde: n.desde })),
    criticas,
    pedidosDeAcesso,
    estoque,
    semMaterial,
  };
}

/** O dia de uma pessoa só, para o Início. */
export async function diaDaPessoa(pessoa: { id: string; empresaId: string; papel: string }): Promise<ItemDoDia[]> {
  const [documentos, fatos] = await Promise.all([
    tiposDoPapel(pessoa.empresaId, pessoa.papel),
    fatosDoDia(pessoa.empresaId, [pessoa.papel]),
  ]);
  return itensDoDia({ id: pessoa.id, papel: pessoa.papel, documentos }, fatos);
}

async function ordensAbertas(empresaId: string): Promise<OrdemDoDia[]> {
  const ordens = await db.query.ordemServico.findMany({
    where: and(eq(schema.ordemServico.empresaId, empresaId), inArray(schema.ordemServico.status, [...OS_ABERTAS])),
    columns: {
      id: true,
      numero: true,
      tipo: true,
      status: true,
      responsavelId: true,
      agendadaPara: true,
      prazoSla: true,
      iniciadaEm: true,
      criadoEm: true,
    },
    with: { cliente: { columns: { nome: true, cidade: true, telefone: true } }, projeto: { columns: { responsavelId: true } } },
  });
  const avisos = await avisosDaVisita(ordens);
  return ordens.map(({ cliente, projeto, ...o }) => ({
    ...o,
    avisado: avisos.has(o.id),
    semWhatsapp: !numeroWhatsapp(cliente.telefone),
    cliente: cliente.nome,
    cidade: cliente.cidade,
    donoId: projeto?.responsavelId ?? null,
  }));
}

async function projetosAndando(empresaId: string): Promise<ProjetoDoDia[]> {
  const projetos = await db.query.projeto.findMany({
    where: and(eq(schema.projeto.empresaId, empresaId), eq(schema.projeto.situacao, "em_andamento")),
    columns: { id: true, responsavelId: true, etapaDesde: true, prazoEtapa: true },
    with: { cliente: { columns: { nome: true } }, etapa: { columns: { nome: true, papelResponsavel: true, terminal: true } } },
  });
  return projetos.map((p) => ({
    id: p.id,
    cliente: p.cliente.nome,
    donoId: p.responsavelId,
    etapa: { nome: p.etapa.nome, papel: p.etapa.papelResponsavel, terminal: p.etapa.terminal },
    etapaDesde: p.etapaDesde,
    prazoEtapa: p.prazoEtapa,
  }));
}

/**
 * A proposta mais nova de cada venda que ainda está no Lead, se já chegou ao
 * cliente. A resposta dele aparece como o projeto sair dali: aprovada anda,
 * reprovada deixa de estar em andamento.
 */
async function propostasNoAr(empresaId: string): Promise<PropostaSemResposta[]> {
  const { proposta, projeto, etapa, cliente } = schema;
  const ultimas = await db
    .selectDistinctOn([proposta.projetoId], {
      projetoId: proposta.projetoId,
      cliente: cliente.nome,
      responsavelId: projeto.responsavelId,
      criadoPorId: proposta.criadoPorId,
      enviadoEm: proposta.enviadoEm,
      vistaEm: proposta.ultimaVisualizacaoEm,
      criadoEm: proposta.criadoEm,
    })
    .from(proposta)
    .innerJoin(projeto, eq(projeto.id, proposta.projetoId))
    .innerJoin(etapa, eq(etapa.id, projeto.etapaId))
    .innerJoin(cliente, eq(cliente.id, projeto.clienteId))
    .where(and(eq(proposta.empresaId, empresaId), eq(projeto.situacao, "em_andamento"), eq(etapa.slug, "lead")))
    .orderBy(proposta.projetoId, desc(proposta.criadoEm));
  return ultimas
    .filter((p) => p.enviadoEm || p.vistaEm)
    .map((p) => ({
      projetoId: p.projetoId,
      cliente: p.cliente,
      donoId: p.responsavelId ?? p.criadoPorId,
      enviadaEm: p.enviadoEm ?? p.criadoEm,
      vistaEm: p.vistaEm,
    }));
}

/** O papel assinado que o cliente mandou pelo link e espera o aceite do escritório. */
async function papeisParaConferir(empresaId: string): Promise<PapelParaConferir[]> {
  const { documento, projeto, cliente } = schema;
  return db
    .select({ projetoId: projeto.id, cliente: cliente.nome, donoId: projeto.responsavelId, tipo: documento.tipo })
    .from(documento)
    .innerJoin(projeto, eq(projeto.id, documento.projetoId))
    .innerJoin(cliente, eq(cliente.id, projeto.clienteId))
    .where(and(eq(documento.empresaId, empresaId), eq(documento.status, "conferir"), eq(projeto.situacao, "em_andamento")));
}

/** Uma linha por usina, com o dia em que o problema começou. O alerta que já tem OS não conta: alguém assumiu. */
async function usinasComAlertaCritico(empresaId: string): Promise<{ nome: string; abertoEm: Date }[]> {
  const { alerta, usina } = schema;
  const linhas = await db
    .select({ nome: usina.nome, abertoEm: min(alerta.abertoEm) })
    .from(alerta)
    .innerJoin(usina, eq(usina.id, alerta.usinaId))
    .where(
      and(eq(alerta.empresaId, empresaId), eq(alerta.status, "aberto"), eq(alerta.severidade, "critico"), isNull(usina.arquivadaEm)),
    )
    .groupBy(usina.id, usina.nome)
    .orderBy(desc(min(alerta.abertoEm)));
  return linhas.flatMap((l) => (l.abertoEm ? [{ nome: l.nome, abertoEm: l.abertoEm }] : []));
}

async function pedidosEsperando(empresaId: string): Promise<number> {
  const [linha] = await db
    .select({ n: count() })
    .from(schema.usuario)
    .where(and(eq(schema.usuario.empresaId, empresaId), isNull(schema.usuario.aprovadoEm)));
  return Number(linha?.n ?? 0);
}

async function estoqueDeHoje(empresaId: string, hoje: string): Promise<EstoqueDoDia> {
  const [d, rascunhos] = await Promise.all([
    demandaDasOsAbertas(empresaId),
    db
      .select({ criadoEm: schema.entradaEstoque.criadoEm })
      .from(schema.entradaEstoque)
      .where(and(eq(schema.entradaEstoque.empresaId, empresaId), eq(schema.entradaEstoque.situacao, "rascunho"))),
  ]);
  const deHoje = d.demandas.filter((x) => x.dia === hoje);
  const materiais = d.itens.flatMap((i) => {
    const quantidade = deHoje.filter((x) => x.itemId === i.id).reduce((t, x) => t + x.quantidade, 0);
    return quantidade > 0 ? [`${quantidadeLegivel(quantidade)} ${i.unidade} de ${i.nome}`] : [];
  });
  return {
    // A mesma conta da tela Consumo e compras, com o prazo que ela usa por padrão.
    // Saldo negativo que nenhuma OS pede é entrada por lançar, e tem a linha dele.
    comprar: preverFalta(d.itens, d.saldos, d.demandas, hoje, PRAZO_DO_FORNECEDOR)
      .filter((l) => l.pedirAte !== null && l.pedirAte <= hoje && (l.demanda > 0 || (l.item.minimo ?? 0) > 0))
      .map((l) => ({ nome: l.item.nome, saldo: l.saldo, faltaEm: l.faltaEm })),
    separar: { ordens: new Set(deHoje.map((x) => x.numero)).size, materiais },
    rascunhos: rascunhos.map((r) => r.criadoEm),
    negativos: d.itens.filter((i) => i.ativo && (d.saldos.get(i.id) ?? 0) < 0).length,
  };
}

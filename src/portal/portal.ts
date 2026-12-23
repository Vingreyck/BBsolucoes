import { randomBytes } from "node:crypto";

import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";

import { cpfValido } from "@/auth/cpf";
import { avisarFuncoes, avisarPessoas } from "@/avisos/avisos";
import { db, schema } from "@/db";
import { semValoresDoBanco, violouUnico } from "@/db/erros";
import { dataBr } from "@/datas";
import {
  esperandoConferir,
  linkWhatsapp,
  naoConta,
  numeroWhatsapp,
  PEDIDO_AO_CLIENTE,
  pedidosAoCliente,
  primeiroNome,
  ROTULO_PEDIDO,
  tiposEntregues,
} from "@/documentos/cobranca";
import { tipoDoDocumento, type TipoDeDocumento } from "@/documentos/conteudo";
import { driveConfigurado } from "@/documentos/drive";
import { filaDeCobranca } from "@/documentos/fila-cobranca";
import { receberDocumento } from "@/documentos/receber";
import { geracaoNoPeriodo } from "@/geracao/dados";
import { hojeEmSergipe } from "@/geracao/parque";
import { dadosDoClienteQueFaltam, type DadoDoCliente } from "@/projeto/contrato";
import { ultimosContratos } from "@/projeto/contrato-dados";

import { cabeNoPdf, fotosEmPdf } from "./fotos";
import {
  linhaDoTempo,
  oQueAcontece,
  pedidosDoPortal,
  visitaPorExtenso,
  voltaAssinado,
  type CodigoDoPortal,
  type PassoNaTela,
} from "./regras";

/**
 * O acompanhamento do cliente, do lado do banco: abrir pelo token, montar a
 * página, receber o documento e os dados que faltam.
 *
 * Quem abre não tem login: o que vale é a chave do link, com 192 bits
 * aleatórios. A página mostra só o que serve a quem tem o projeto — os passos, a
 * visita marcada, o que falta — e não escreve CPF, endereço nem valor. Ela leva,
 * porém, ao contrato (enquanto espera a assinatura) e aos relatórios das visitas,
 * que têm esses dados: por isso trocar o link troca os deles também.
 */

type TipoDocumento = (typeof schema.tipoDocumento.enumValues)[number];

export async function abrirPortal(token: string) {
  if (!/^[\w-]{20,64}$/.test(token)) return null;
  const achado = await db.query.portalProjeto.findFirst({
    where: eq(schema.portalProjeto.token, token),
    with: {
      projeto: {
        with: {
          empresa: { columns: { id: true, nome: true, logo: true } },
          cliente: true,
          etapa: { columns: { id: true, slug: true, ordem: true } },
          responsavel: { columns: { nome: true, telefone: true, ativo: true } },
          usina: { columns: { id: true, arquivadaEm: true } },
        },
      },
    },
  });
  return achado ?? null;
}

export type PortalAberto = NonNullable<Awaited<ReturnType<typeof abrirPortal>>>;

export interface Acompanhamento {
  empresa: { nome: string; logo: string | null };
  cliente: string;
  /** "Sistema de 5,4 kWp · 10 placas" */
  sistema: string | null;
  topo: { titulo: string; texto: string; suaVez: boolean };
  passos: PassoNaTela[];
  andando: boolean;
  visitas: { id: string; titulo: string; quando: string; quem: string | null; agora: boolean }[];
  pedidos: { tipo: string; titulo: string; pedido: string; devolvido: string | null }[];
  /** O contrato para ler e assinar, só enquanto ele espera a assinatura. */
  contrato: string | null;
  dados: { faltam: DadoDoCliente[]; pj: boolean };
  recebidos: { tipo: string; titulo: string; quando: Date | null; conferindo: boolean }[];
  /** Os tipos que ele pode mandar além do que está sendo pedido (o verso, mais uma página). */
  outros: { tipo: string; titulo: string }[];
  geracao: {
    dias: { dia: string; kwh: number | null }[];
    media: number | null;
    mes: number;
    total: number;
    desde: string;
  } | null;
  relatorios: { titulo: string; link: string }[];
  whatsapp: { link: string; quem: string } | null;
}

const VISITA_ABERTA = ["agendada", "em_deslocamento", "em_andamento"] as const;
const TITULO_DA_VISITA: Record<string, string> = {
  vistoria: "Visita técnica",
  instalacao: "Instalação da usina",
  limpeza: "Limpeza das placas",
};
const DIA_MS = 86_400_000;
const NUMERO = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });

export async function montarAcompanhamento(portal: PortalAberto, agora = new Date()): Promise<Acompanhamento> {
  const p = portal.projeto;
  const { empresaId } = portal;
  const usinaId = p.usina && !p.usina.arquivadaEm ? p.usina.id : null;
  const hoje = hojeEmSergipe(agora);
  const amanha = new Date(Date.parse(hoje) + DIA_MS);

  const [etapas, eventos, [cobranca], docs, exigencias, contratos, [proposta], ordens, geracao, relatorios, adms] =
    await Promise.all([
      db.query.etapa.findMany({
        where: eq(schema.etapa.empresaId, empresaId),
        columns: { id: true, slug: true, ordem: true },
      }),
      db.query.projetoEvento.findMany({
        where: eq(schema.projetoEvento.projetoId, p.id),
        columns: { etapaDeId: true, etapaParaId: true, ocorridoEm: true },
      }),
      filaDeCobranca(empresaId, { projetoId: p.id }),
      db
        .select({
          tipo: schema.documento.tipo,
          status: schema.documento.status,
          criadoEm: schema.documento.criadoEm,
          dele: schema.documento.enviadoPeloCliente,
        })
        .from(schema.documento)
        .where(
          and(
            eq(schema.documento.empresaId, empresaId),
            or(
              eq(schema.documento.projetoId, p.id),
              and(eq(schema.documento.clienteId, p.clienteId), isNull(schema.documento.projetoId)),
            ),
          ),
        ),
      db.query.exigenciaDocumento.findMany({
        where: and(eq(schema.exigenciaDocumento.empresaId, empresaId), eq(schema.exigenciaDocumento.exigeAssinatura, true)),
        columns: { tipo: true },
      }),
      ultimosContratos(empresaId, [p.id]),
      db
        .select({ n: count() })
        .from(schema.proposta)
        .where(and(eq(schema.proposta.projetoId, p.id), isNotNull(schema.proposta.enviadoEm))),
      db.query.ordemServico.findMany({
        where: and(eq(schema.ordemServico.projetoId, p.id), eq(schema.ordemServico.empresaId, empresaId)),
        columns: { id: true, tipo: true, status: true, agendadaPara: true, concluidaEm: true, relatorioToken: true },
        with: { responsavel: { columns: { nome: true } } },
        orderBy: asc(schema.ordemServico.agendadaPara),
      }),
      usinaId ? geracaoNoPeriodo(empresaId, new Date(0), amanha, [usinaId]) : null,
      usinaId
        ? db
            .select({ mes: schema.relatorioGeracao.mes, token: schema.relatorioGeracao.token })
            .from(schema.relatorioGeracao)
            .where(and(eq(schema.relatorioGeracao.usinaId, usinaId), isNotNull(schema.relatorioGeracao.enviadoEm)))
            .orderBy(desc(schema.relatorioGeracao.mes))
            .limit(3)
        : [],
      db
        .select({ nome: schema.usuario.nome, telefone: schema.usuario.telefone })
        .from(schema.usuario)
        .where(
          and(
            eq(schema.usuario.empresaId, empresaId),
            eq(schema.usuario.papel, "adm"),
            eq(schema.usuario.ativo, true),
            isNotNull(schema.usuario.aprovadoEm),
          ),
        )
        .orderBy(asc(schema.usuario.criadoEm)),
    ]);

  const { passos, atual } = linhaDoTempo({
    etapas,
    etapaAtualId: p.etapa.id,
    eventos: eventos.map((e) => ({ deId: e.etapaDeId, paraId: e.etapaParaId, quando: e.ocorridoEm })),
    concluido: p.situacao === "concluido",
  });
  const passo = passos[atual].chave;
  const andando = p.situacao === "em_andamento";

  // ------------------------------------------------------------- o que falta
  const contrato = contratos.get(p.id) ?? null;
  const contratoMandado = Boolean(contrato?.enviadoEm);
  const conferindo = esperandoConferir(docs);
  const falta = cobranca ? pedidosDoPortal(cobranca.tipos, contratoMandado, conferindo.has("contrato")) : [];
  const pedidos = falta.map((tipo) => ({
    tipo,
    titulo: ROTULO_PEDIDO[tipo] ?? tipo,
    pedido: maiuscula(PEDIDO_AO_CLIENTE[tipo] ?? tipo),
    devolvido: cobranca?.devolvidos[tipo] ?? null,
  }));
  const contratoParaAssinar = contratoMandado && falta.includes("contrato");
  const dadosFaltam = andando && passo !== "proposta" ? dadosDoClienteQueFaltam(p.cliente) : [];

  const assinatura = new Set<string>(exigencias.map((e) => e.tipo)).add("contrato");
  const entregues = tiposEntregues(docs, assinatura);
  const recebidos = pedidosAoCliente([...entregues, ...conferindo]).map((tipo) => ({
    tipo,
    titulo: ROTULO_PEDIDO[tipo] ?? tipo,
    conferindo: conferindo.has(tipo) && !entregues.has(tipo),
    quando: docs
      .filter((d) => d.tipo === tipo && d.dele && (d.status === "conferir" || !naoConta(d.status)))
      .reduce<Date | null>((maior, d) => (!maior || d.criadoEm > maior ? d.criadoEm : maior), null),
  }));

  // ---------------------------------------------------------------- visitas
  const inicioDeHoje = Date.parse(hoje); // o relógio de parede traz a hora local nos campos UTC
  const visitas = ordens
    .filter((o) => (VISITA_ABERTA as readonly string[]).includes(o.status))
    .map((o) => ({
      id: o.id,
      tipo: o.tipo,
      titulo: TITULO_DA_VISITA[o.tipo] ?? "Visita da equipe",
      agora: o.status !== "agendada",
      quando: o.status !== "agendada" ? "Hoje" : o.agendadaPara ? visitaPorExtenso(o.agendadaPara) : "",
      quem: o.responsavel ? primeiroNome(o.responsavel.nome) : null,
      dia: o.agendadaPara?.getTime() ?? 0,
    }))
    // Data que já passou e ninguém remarcou só confundiria.
    .filter((v) => v.agora || v.dia >= inicioDeHoje);
  const tipoDaVisita = passo === "visita" ? "vistoria" : passo === "instalacao" ? "instalacao" : null;
  const daVez = visitas.find((v) => v.tipo === tipoDaVisita);

  const topo = oQueAcontece({
    situacao: p.situacao,
    passo,
    faltaDoCliente: pedidos.length > 0 || dadosFaltam.length > 0,
    contratoParaAssinar,
    contratoConferindo: conferindo.has("contrato"),
    propostaEnviada: Number(proposta?.n ?? 0) > 0,
    visita: daVez ? (daVez.agora ? "acontecendo" : "marcada") : null,
    concessionaria: p.concessionaria?.trim() || null,
    enviadoEm: p.energisaEnviadoEm ? dataBr(p.energisaEnviadoEm) : null,
  });

  // ---------------------------------------------------------------- contato
  const contato = [p.responsavel?.ativo ? p.responsavel : null, ...adms]
    .map((u) => (u ? { nome: u.nome, numero: numeroWhatsapp(u.telefone) } : null))
    .find((u) => u?.numero);

  // Encerrado: a página diz isso e para. Visita, relatório e geração de um negócio
  // que acabou não ficam à mostra num link que ninguém mais acompanha.
  const encerrado = p.situacao === "cancelado";
  const placas = p.moduloQtd ? `${p.moduloQtd} placa${p.moduloQtd > 1 ? "s" : ""}` : null;
  const potencia = Number(p.potenciaKwp) > 0 ? `Sistema de ${NUMERO.format(Number(p.potenciaKwp))} kWp` : null;

  return {
    empresa: { nome: p.empresa.nome, logo: p.empresa.logo },
    cliente: primeiroNome(p.cliente.nome),
    sistema: [potencia, placas].filter(Boolean).join(" · ") || null,
    topo,
    passos,
    andando,
    visitas: encerrado ? [] : visitas.map(({ id, titulo, quando, quem, agora }) => ({ id, titulo, quando, quem, agora })),
    pedidos,
    contrato: contratoParaAssinar && contrato ? `/r/c/${contrato.token}` : null,
    dados: { faltam: dadosFaltam, pj: p.cliente.tipo === "pj" },
    recebidos: encerrado ? [] : recebidos,
    outros: andando
      ? tiposAceitos(contratoMandado)
          .filter((t) => !falta.includes(t))
          .map((tipo) => ({ tipo, titulo: ROTULO_PEDIDO[tipo] ?? "Outro documento" }))
      : [],
    geracao: geracao && usinaId && !encerrado ? resumoDaGeracao(geracao.get(usinaId) ?? [], hoje) : null,
    relatorios: encerrado
      ? []
      : [
          ...relatorios.map((r) => ({ titulo: `Geração de ${r.mes.slice(5)}/${r.mes.slice(0, 4)}`, link: `/r/g/${r.token}` })),
          ...ordens
            .filter((o) => o.status === "concluida" && o.relatorioToken)
            .map((o) => ({
              titulo: `${TITULO_DA_VISITA[o.tipo] ?? "Visita da equipe"}${o.concluidaEm ? ` em ${dataBr(o.concluidaEm)}` : ""}`,
              link: `/r/${o.relatorioToken}`,
            })),
        ],
    whatsapp: contato?.numero
      ? {
          quem: primeiroNome(contato.nome),
          link: linkWhatsapp(contato.numero, `Olá! Aqui é ${p.cliente.nome.trim()}. É sobre o meu projeto de energia solar.`),
        }
      : null,
  };
}

function maiuscula(texto: string): string {
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

/** Os últimos 30 dias, o mês e o total. Nulo enquanto a usina não tem leitura. */
function resumoDaGeracao(leituras: { dia: string; kwh: number }[], hoje: string): Acompanhamento["geracao"] {
  if (!leituras.length) return null;
  const porDia = new Map(leituras.map((l) => [l.dia, l.kwh]));
  const dias = Array.from({ length: 30 }, (_, i) => {
    const dia = new Date(Date.parse(hoje) - (29 - i) * DIA_MS).toISOString().slice(0, 10);
    return { dia, kwh: porDia.get(dia) ?? null };
  });
  // O dia de hoje ainda está pela metade: não entra na média.
  const fechados = dias.slice(0, -1).flatMap((d) => (d.kwh === null ? [] : [d.kwh]));
  const soma = (l: number[]) => l.reduce((t, n) => t + n, 0);
  return {
    dias,
    media: fechados.length ? soma(fechados) / fechados.length : null,
    mes: soma(leituras.filter((l) => l.dia.startsWith(hoje.slice(0, 7))).map((l) => l.kwh)),
    total: soma(leituras.map((l) => l.kwh)),
    desde: leituras.reduce((menor, l) => (l.dia < menor ? l.dia : menor), hoje),
  };
}

// ------------------------------------------------------------------ a visita

const ROBO = /whatsapp|facebookexternalhit|telegrambot|slackbot|bot|crawler|spider|preview/i;

/**
 * Anota que o cliente abriu. A prévia que o WhatsApp faz do link não conta, e a
 * mesma pessoa mexendo na página por meia hora é uma visita só.
 */
export async function anotarVisita(projetoId: string, navegador: string): Promise<void> {
  if (!navegador || ROBO.test(navegador)) return;
  await db
    .update(schema.portalProjeto)
    .set({
      visitas: sql`${schema.portalProjeto.visitas} + 1`,
      primeiraVisitaEm: sql`coalesce(${schema.portalProjeto.primeiraVisitaEm}, now())`,
      ultimaVisitaEm: new Date(),
    })
    .where(
      and(
        eq(schema.portalProjeto.projetoId, projetoId),
        sql`coalesce(${schema.portalProjeto.ultimaVisitaEm} < now() - interval '30 minutes', true)`,
      ),
    );
}

// ------------------------------------------------------------- o que chega

/** O maior corpo que a rota aceita ler, um pouco abaixo do teto do `Caddyfile` (`/r/a/*`). */
export const CORPO_MAXIMO = 42 * 1024 * 1024;
const ARQUIVO_MAXIMO = 20 * 1024 * 1024;
const ARQUIVOS_POR_ENVIO = 12;
const ARQUIVOS_POR_DIA = 40;
/** A papelada inteira de um projeto, em foto boa, não passa de 100 MB. */
const BYTES_POR_DIA = 300 * 1024 * 1024;
/** Juntar doze fotos leva um ou dois segundos. */
const PRAZO_DO_PDF = 60_000;

/**
 * O que o cliente pode mandar por aqui. O contrato, só depois que a empresa
 * mandou o dela: antes disso não há o que assinar, e um "contrato assinado"
 * faria o projeto andar.
 */
function tiposAceitos(contratoMandado: boolean): string[] {
  return [...Object.keys(PEDIDO_AO_CLIENTE).filter((t) => t !== "contrato" || contratoMandado), "outro"];
}

export async function receberDoCliente(portal: PortalAberto, tipo: string, arquivos: File[]): Promise<CodigoDoPortal> {
  const p = portal.projeto;
  if (p.situacao !== "em_andamento") return "parado";
  const cheios = arquivos.filter((a) => a.size > 0);
  if (!cheios.length) return "vazio";
  if (cheios.length > ARQUIVOS_POR_ENVIO) return "muitos";
  if (cheios.some((a) => a.size > ARQUIVO_MAXIMO)) return "grande";

  const contrato = (await ultimosContratos(portal.empresaId, [p.id])).get(p.id);
  if (!tiposAceitos(Boolean(contrato?.enviadoEm)).includes(tipo)) return "tipo";

  const [{ hoje, bytes }] = await db
    .select({ hoje: count(), bytes: sql<string>`coalesce(sum(${schema.documento.tamanhoBytes}), 0)` })
    .from(schema.documento)
    .where(
      and(
        eq(schema.documento.projetoId, p.id),
        eq(schema.documento.enviadoPeloCliente, true),
        gte(schema.documento.criadoEm, new Date(Date.now() - DIA_MS)),
      ),
    );
  const chegando = cheios.reduce((soma, a) => soma + a.size, 0);
  if (Number(hoje) >= ARQUIVOS_POR_DIA || Number(bytes) + chegando > BYTES_POR_DIA) return "limite";

  const lidos: { conteudo: Uint8Array; real: TipoDeDocumento }[] = [];
  for (const a of cheios) {
    const conteudo = new Uint8Array(await a.arrayBuffer());
    const real = tipoDoDocumento(conteudo);
    // Word e Excel ficam de fora: do cliente vem foto ou PDF, e planilha de
    // desconhecido pode trazer macro para quem abrir aqui dentro.
    if (!real || !(real.mime === "application/pdf" || real.mime.startsWith("image/"))) return "formato";
    lidos.push({ conteudo, real });
  }
  if (!driveConfigurado()) return "fora";

  const assinado = voltaAssinado(tipo);
  const prontos = await juntarFotos(lidos, ROTULO_PEDIDO[tipo] ?? "Documento");
  let guardados = 0;
  try {
    for (const { conteudo, real } of prontos) {
      await receberDocumento({
        empresaId: portal.empresaId,
        projeto: p,
        tipo: tipo as TipoDocumento,
        assinado,
        conteudo,
        real,
        usuarioId: null,
      });
      guardados++;
    }
  } catch (e) {
    console.error(
      `[acompanhamento] envio do cliente no projeto ${p.id} falhou (${guardados} guardado(s)):`,
      e instanceof Error ? semValoresDoBanco(e).mensagem : e,
    );
    if (!guardados) return "fora";
  }
  await avisarQueChegou(portal, tipo);
  return guardados === prontos.length ? "ok" : "parte";
}

type Lido = { conteudo: Uint8Array; real: TipoDeDocumento };

/** Duas fotos ou mais viram um PDF. Se não der para montar, seguem soltas: o papel chega do mesmo jeito. */
async function juntarFotos(lidos: Lido[], titulo: string): Promise<Lido[]> {
  const fotos = lidos.filter((l) => cabeNoPdf(l.real.mime));
  if (fotos.length < 2) return lidos;
  try {
    const conteudo = await comPrazo(
      fotosEmPdf(fotos.map((f) => f.conteudo), titulo),
      PRAZO_DO_PDF,
    );
    return [...lidos.filter((l) => !fotos.includes(l)), { conteudo, real: { mime: "application/pdf", extensao: ".pdf" } }];
  } catch (e) {
    console.error("[acompanhamento] as fotos não viraram um PDF e seguiram soltas:", e instanceof Error ? e.message : e);
    return lidos;
  }
}

/** Quem espera por isto ocupa uma vaga de envio, e a vaga tem de voltar sempre. */
function comPrazo<T>(feito: Promise<T>, ms: number): Promise<T> {
  let relogio: NodeJS.Timeout;
  const estourou = new Promise<never>((_, falhar) => {
    relogio = setTimeout(() => falhar(new Error(`passou de ${ms / 1000} s`)), ms);
  });
  return Promise.race([feito, estourou]).finally(() => clearTimeout(relogio));
}

/** Um aviso por projeto por dia, com tudo o que chegou: seis fotos não são seis toques. */
async function avisarQueChegou(portal: PortalAberto, ultimo: string): Promise<void> {
  const p = portal.projeto;
  const dia = hojeEmSergipe();
  const hoje = await db
    .selectDistinct({ tipo: schema.documento.tipo })
    .from(schema.documento)
    .where(
      and(
        eq(schema.documento.projetoId, p.id),
        eq(schema.documento.enviadoPeloCliente, true),
        sql`(${schema.documento.criadoEm} at time zone 'America/Maceio')::date = ${dia}::date`,
      ),
    );
  const nomes = [...pedidosAoCliente(hoje.map((h) => h.tipo)).map((t) => ROTULO_PEDIDO[t]), ...(hoje.some((h) => h.tipo === "outro") ? ["Outro documento"] : [])];
  const aviso = {
    tipo: "documento" as const,
    titulo: `${p.cliente.nome} mandou documentos`,
    texto: `Pelo link de acompanhamento: ${nomes.join(", ")}. ${
      hoje.some((h) => voltaAssinado(h.tipo))
        ? "Abra, confira a assinatura e aceite na pasta: o projeto espera por isso."
        : "Confira na pasta; se não servir, devolva com o motivo."
    }`,
    link: `/documentos/${p.id}`,
    projetoId: p.id,
    chave: `portal-doc:${p.id}:${dia}`,
    celular: 3 * 60_000,
  };
  await avisarPessoas(db, portal.empresaId, [p.responsavelId], aviso, { repetido: "atualizar" });
  // Papel assinado e pagamento são do administrador também.
  if (voltaAssinado(ultimo) || ultimo === "recibo") {
    await avisarFuncoes(db, portal.empresaId, ["adm"], aviso, { repetido: "atualizar" });
  }
}

const digitos = (v: string) => v.replace(/\D/g, "");
const limpo = (v: string, maximo: number) => v.replace(/\s+/g, " ").trim().slice(0, maximo);

/**
 * O CPF, o CEP e o endereço que faltam para o contrato, preenchidos por ele.
 *
 * Só completa o que está em branco: a página não mostra o que já existe, e quem
 * tem o link não troca o cadastro de ninguém.
 */
export async function completarCadastro(
  portal: PortalAberto,
  d: Record<"documento" | "cep" | "logradouro" | "numero" | "complemento" | "bairro", string>,
): Promise<CodigoDoPortal> {
  const p = portal.projeto;
  if (p.situacao !== "em_andamento") return "parado";
  const c = p.cliente;
  const faltam = dadosDoClienteQueFaltam(c);
  if (!faltam.length) return "dados";

  const novo: Partial<typeof schema.cliente.$inferInsert> = {};
  if (faltam.includes("cpf")) {
    const doc = digitos(d.documento);
    if (c.tipo === "pj" ? doc.length !== 14 : !cpfValido(doc)) return "cpf";
    novo.cpfCnpj = doc;
  }
  if (faltam.includes("cep")) {
    const cep = digitos(d.cep);
    if (cep.length !== 8) return "cep";
    novo.cep = cep;
  }
  if (faltam.includes("endereco")) {
    // A rua que já estava no cadastro fica: só entra o que faltava dela.
    const campo = (atual: string | null, veio: string, maximo: number) => atual?.trim() || limpo(veio, maximo);
    novo.logradouro = campo(c.logradouro, d.logradouro, 200);
    novo.numero = campo(c.numero, d.numero, 20);
    novo.bairro = campo(c.bairro, d.bairro, 120);
    if (!novo.logradouro || !novo.numero || !novo.bairro) return "endereco";
    if (!c.complemento?.trim() && limpo(d.complemento, 120)) novo.complemento = limpo(d.complemento, 120);
  }

  const avisar = (titulo: string, texto: string, chave: string) =>
    avisarPessoas(
      db,
      portal.empresaId,
      [p.responsavelId],
      { tipo: "documento", titulo, texto, link: `/projeto/${p.id}`, projetoId: p.id, chave: `${chave}:${p.id}`, celular: true },
      { repetido: "atualizar" },
    );
  try {
    await db
      .update(schema.cliente)
      .set({ ...novo, atualizadoEm: new Date() })
      .where(and(eq(schema.cliente.id, c.id), eq(schema.cliente.empresaId, portal.empresaId)));
  } catch (e) {
    if (!violouUnico(e, "cliente_doc_uq")) throw e;
    // A página não diz o motivo, e as tentativas por hora são poucas (`dados/route.ts`):
    // o formulário não serve para descobrir quem é cliente. A equipe fica sabendo,
    // porque o cadastro pode estar repetido.
    await avisar(
      `Confira o cadastro de ${c.nome}`,
      `Pelo link, foi digitado um ${c.tipo === "pj" ? "CNPJ" : "CPF"} que já está em outro cliente. Pode ser cadastro repetido.`,
      "portal-cpf",
    );
    return "conferir";
  }
  await avisar(`${c.nome} completou o cadastro`, "Os dados que faltavam para o contrato já estão no projeto.", "portal-dados");
  return "dados";
}

// ---------------------------------------------------------- o lado da equipe

export interface LinkDoPortal {
  token: string;
  enviadoEm: Date | null;
  ultimaVisitaEm: Date | null;
  visitas: number;
}

const novoToken = () => randomBytes(24).toString("base64url");

/** O link de cada projeto. Quem ainda não tem ganha um agora. */
export async function garantirPortais(
  empresaId: string,
  projetoIds: string[],
  usuarioId: string | null,
): Promise<Map<string, LinkDoPortal>> {
  const ids = [...new Set(projetoIds)];
  if (!ids.length) return new Map();
  const { portalProjeto: t } = schema;
  const ler = () =>
    db
      .select({
        projetoId: t.projetoId,
        token: t.token,
        enviadoEm: t.enviadoEm,
        ultimaVisitaEm: t.ultimaVisitaEm,
        visitas: t.visitas,
      })
      .from(t)
      .where(and(eq(t.empresaId, empresaId), inArray(t.projetoId, ids)));

  let linhas = await ler();
  const tem = new Set(linhas.map((l) => l.projetoId));
  const faltam = ids.filter((id) => !tem.has(id));
  if (faltam.length) {
    // O id vem de quem chama: só vira link se o projeto for mesmo desta empresa.
    const daqui = await db
      .select({ id: schema.projeto.id })
      .from(schema.projeto)
      .where(and(eq(schema.projeto.empresaId, empresaId), inArray(schema.projeto.id, faltam)));
    if (daqui.length) {
      await db
        .insert(t)
        .values(daqui.map(({ id }) => ({ projetoId: id, empresaId, token: novoToken(), criadoPorId: usuarioId })))
        .onConflictDoNothing();
      linhas = await ler();
    }
  }
  return new Map(linhas.map(({ projetoId, ...l }) => [projetoId, l]));
}

/**
 * O link antigo para de abrir. Para quando ele foi parar com quem não devia.
 *
 * O contrato e os relatórios têm endereço próprio, e a página levava a eles: quem
 * guardou um continuaria abrindo o CPF e o endereço do cliente. Trocam todos.
 */
export async function trocarPortal(empresaId: string, projetoId: string): Promise<void> {
  const { portalProjeto, projeto, contrato, ordemServico, relatorioGeracao } = schema;
  await db.transaction(async (tx) => {
    const [trocado] = await tx
      .update(portalProjeto)
      .set({ token: novoToken(), enviadoEm: null, primeiraVisitaEm: null, ultimaVisitaEm: null, visitas: 0, criadoEm: new Date() })
      .where(and(eq(portalProjeto.projetoId, projetoId), eq(portalProjeto.empresaId, empresaId)))
      .returning({ id: portalProjeto.projetoId });
    if (!trocado) return;

    const contratos = await tx.select({ id: contrato.id }).from(contrato).where(eq(contrato.projetoId, projetoId));
    for (const { id } of contratos) await tx.update(contrato).set({ token: novoToken() }).where(eq(contrato.id, id));

    const ordens = await tx
      .select({ id: ordemServico.id })
      .from(ordemServico)
      .where(and(eq(ordemServico.projetoId, projetoId), isNotNull(ordemServico.relatorioToken)));
    for (const { id } of ordens) await tx.update(ordemServico).set({ relatorioToken: novoToken() }).where(eq(ordemServico.id, id));

    const daUsina = await tx
      .select({ id: relatorioGeracao.id })
      .from(relatorioGeracao)
      .innerJoin(projeto, eq(projeto.usinaId, relatorioGeracao.usinaId))
      .where(eq(projeto.id, projetoId));
    for (const { id } of daUsina) await tx.update(relatorioGeracao).set({ token: novoToken() }).where(eq(relatorioGeracao.id, id));
  });
}

export async function marcarPortalEnviado(empresaId: string, projetoId: string): Promise<void> {
  await db
    .update(schema.portalProjeto)
    .set({ enviadoEm: new Date() })
    .where(and(eq(schema.portalProjeto.projetoId, projetoId), eq(schema.portalProjeto.empresaId, empresaId)));
}

export function enderecoDoPortal(origem: string, token: string): string {
  return `${origem}/acompanhar/${token}`;
}

/**
 * O dia de cada pessoa: o que espera por ela hoje, em poucas linhas. Sem banco,
 * conferido por `testar-rotina.ts` (dentro do `npm run testar:regras`).
 *
 * A mesma lista serve a dois lugares, para um nunca contradizer o outro: o bloco
 * "Para você hoje" do Início e o aviso que toca o celular de manhã.
 *
 * Quem vê o quê segue a divisão do trabalho: o técnico, as OS dele; o vendedor,
 * os clientes dele; o engenheiro, o que depende da concessionária; o estoque, o
 * que separar e comprar; o administrador, o que ninguém mais veria.
 */

import { ROTULO_DOCUMENTO } from "@/documentos/rotulos";
import { diaDe, somarDias, type OsSemMaterial } from "@/estoque/analise";
import { materiaisEmTexto } from "@/estoque/regras";
import { diasSeguintes, nomeCurto } from "@/os/mensagem-visita";
import { relogioDe } from "@/os/relogio";
import { numeroOs, TIPO_ROTULO } from "@/os/tipos";
import { LIMITES, type Verificacao } from "@/sistema/saude";

const HORA = 3_600_000;
const DIA = 24 * HORA;

/** Proposta vista (ou enviada) há estes dias e sem resposta já pede um telefonema. */
export const DIAS_DA_PROPOSTA = 3;
/** Depois de um mês, lembrar todo dia não ajuda: a venda esfriou. */
const PROPOSTA_FRIA = 30;
/** Os dias em que a proposta parada toca o celular; nos outros, só acompanha. */
const LEMBRAR_PROPOSTA = new Set([DIAS_DA_PROPOSTA, 7, 15]);
/** O mesmo limite da esteira e do Início para dizer que um projeto parou. */
export const DIAS_PARADO = 15;
/** Passou disto, o assunto deixa de tocar o celular sozinho: já tocou a semana inteira. */
const RECENTE = 7;
/** Depois de cobrado, o cliente tem estes dias para juntar os papéis. */
const COBRAR_DE_NOVO = 4;
/** Uma instalação leva dois ou três dias: quem já começou não está atrasado. */
const DIAS_DE_OBRA = 3;
/** Falta de material para uma OS aparece com uma semana de folga, que é o prazo do fornecedor. */
const VER_FALTA = 7;
/** E toca o celular quando só resta comprar na cidade ou remarcar. */
const RESOLVER_FALTA = 3;

// ------------------------------------------------------------------ os fatos

export interface OrdemDoDia {
  id: string;
  numero: number;
  tipo: string;
  status: string;
  cliente: string;
  cidade: string | null;
  responsavelId: string | null;
  /** Relógio de parede, como na tabela: a hora local nos campos UTC. */
  agendadaPara: Date | null;
  prazoSla: Date | null;
  iniciadaEm: Date | null;
  criadoEm: Date;
  /** O cliente já sabe o dia que está marcado. */
  avisado: boolean;
  /** O cadastro do cliente não tem um telefone que sirva para o WhatsApp. */
  semWhatsapp: boolean;
  /** Quem cuida da venda a que a OS serve. */
  donoId: string | null;
}

export interface PropostaSemResposta {
  projetoId: string;
  cliente: string;
  donoId: string | null;
  enviadaEm: Date;
  /** A última vez que o cliente abriu. Nulo = enviada e nunca aberta. */
  vistaEm: Date | null;
}

export interface ProjetoDoDia {
  id: string;
  cliente: string;
  donoId: string | null;
  etapa: { nome: string; papel: string | null; terminal: boolean };
  etapaDesde: Date;
  prazoEtapa: Date | null;
}

export interface ClienteDevendo {
  projetoId: string;
  cliente: string;
  donoId: string | null;
  /** O que falta mandar. */
  tipos: string[];
  etapaDesde: Date | null;
  cobradoEm: Date | null;
  semWhatsapp: boolean;
}

export interface PapelParaConferir {
  projetoId: string;
  cliente: string;
  donoId: string | null;
  tipo: string;
}

export interface EstoqueDoDia {
  /** Já passou da hora de pedir ao fornecedor. */
  comprar: { nome: string; saldo: number; faltaEm: string | null }[];
  /** O que as OS de hoje levam: "40 m de Cabo 6 mm". */
  separar: { ordens: number; materiais: string[] };
  /** Notas lidas que ninguém conferiu nem lançou. */
  rascunhos: Date[];
  negativos: number;
}

export interface FatosDoDia {
  agora: Date;
  /** Contas ativas: o que está no nome de quem saiu da empresa conta como sem dono. */
  ativos: ReadonlySet<string>;
  /** As funções que têm alguém: sem estoquista, quem compra é o administrador. */
  papeis: ReadonlySet<string>;
  ordens: OrdemDoDia[];
  propostas: PropostaSemResposta[];
  projetos: ProjetoDoDia[];
  devendo: ClienteDevendo[];
  conferir: PapelParaConferir[];
  aprovados: { projetoId: string; cliente: string; desde: Date }[];
  /** Usinas com alerta crítico que ninguém assumiu ainda. */
  criticas: { nome: string; abertoEm: Date }[];
  pedidosDeAcesso: number;
  estoque: EstoqueDoDia | null;
  /** As OS marcadas que o estoque não cobre. */
  semMaterial: OsSemMaterial[];
}

export interface PessoaDoDia {
  id: string;
  papel: string;
  /** Os tipos de documento que esta pessoa pode abrir. */
  documentos: ReadonlySet<string>;
}

// ------------------------------------------------------------------ os itens

export type Tom = "perigo" | "atencao" | "normal";

export type Assunto =
  | "visita"
  | "atrasada"
  | "agendar"
  | "agenda"
  | "proposta"
  | "cobrar"
  | "conferir"
  | "concessionaria"
  | "prazo"
  | "parado"
  | "usina"
  | "acesso"
  | "compra"
  | "separar"
  | "material"
  | "nota"
  | "saldo";

export interface ItemDoDia {
  assunto: Assunto;
  /** A linha, igual na tela e no celular. */
  texto: string;
  /** Só na tela: quem, ou o que fazer. */
  detalhe?: string;
  link: string;
  tom: Tom;
  /**
   * Pede ação hoje: sozinho já vale tocar o celular. Falso = vai junto quando há
   * outro motivo, e às segundas. É o que impede o mesmo projeto parado de tocar
   * o celular todo dia, até ninguém mais ler o aviso.
   */
  agir: boolean;
}

const EM_CAMPO = new Set(["em_deslocamento", "em_andamento"]);
const PESO_DO_TOM: Record<Tom, number> = { perigo: 0, atencao: 1, normal: 2 };
/** O trabalho com hora marcada abre a lista: é por ele que a pessoa começa o dia. */
const PRIMEIRO = new Set<Assunto>(["visita", "separar"]);

/** O fim do nome de empresa que não ajuda a reconhecer. "SA" solto fica: também é o sobrenome Sá. */
const FIM_DE_EMPRESA = /(?:[\s,-]+(?:ltda|eireli|epp|mei?|s\/a|s\.a\.?)\.?)+$/i;

/**
 * "Maria José da Silva" → "Maria Silva". O que já é curto fica inteiro: boa parte
 * dos clientes é empresa, e "Clínica São Lucas" não pode virar "Clínica Lucas".
 */
export function nomeDoCliente(nome: string): string {
  const partes = nome.trim().replace(FIM_DE_EMPRESA, "").split(/\s+/);
  const inteiro = partes.join(" ");
  return partes.length === 3 && inteiro.length <= 24 ? inteiro : nomeCurto(inteiro);
}

/** "Maria Silva", "Maria Silva e José Lima", "Maria Silva, José Lima e mais 2". */
export function listar(nomes: string[], cabem = 2): string {
  if (nomes.length <= cabem) return nomes.join(" e ");
  return `${nomes.slice(0, cabem).join(", ")} e mais ${nomes.length - cabem}`;
}

/** Dias de calendário entre dois dias escritos "2026-12-23". */
function distancia(de: string, ate: string): number {
  return Math.round((Date.parse(ate) - Date.parse(de)) / DIA);
}

const diaDoRelogio = (d: Date) => d.toISOString().slice(0, 10);
const diaMes = (dia: string) => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`;
/** "08:00". Marcada à meia-noite é marcada sem hora. */
const horaDe = (d: Date) => {
  const hora = d.toISOString().slice(11, 16);
  return hora === "00:00" ? null : hora;
};
const haDias = (n: number) => (n <= 0 ? "hoje" : n === 1 ? "ontem" : `há ${n} dias`);

const SEMANA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const NO_DIA = ["no domingo", "na segunda", "na terça", "na quarta", "na quinta", "na sexta", "no sábado"];

/** O que espera por esta pessoa hoje, o mais importante primeiro. */
export function itensDoDia(pessoa: PessoaDoDia, f: FatosDoDia): ItemDoDia[] {
  const relogio = relogioDe(f.agora);
  const hoje = diaDoRelogio(relogio);
  const adm = pessoa.papel === "adm";
  const engenheiro = pessoa.papel === "engenheiro";

  /** É desta pessoa — ou não é de ninguém, e aí é do administrador. */
  const meu = (donoId: string | null) => {
    const dono = donoId && f.ativos.has(donoId) ? donoId : null;
    return dono === null ? adm : dono === pessoa.id;
  };
  const itens: ItemDoDia[] = [];
  const por = (item: ItemDoDia | null) => {
    if (item) itens.push(item);
  };

  const tudo = pessoa.papel !== "estoque";
  const escritorio = adm || engenheiro || pessoa.papel === "vendedor";

  if (tudo) {
    const minhas = f.ordens.filter((o) => o.responsavelId === pessoa.id);
    por(visitasDeHoje(minhas, hoje, relogio));
    por(minhasDeOutroDia(minhas, hoje, pessoa.id));
  }
  if (adm) {
    por(passaramDoDia(f.ordens.filter((o) => o.responsavelId !== pessoa.id), hoje));
    por(esperandoAgenda(f.ordens, hoje, f.ativos));
    if (f.pedidosDeAcesso > 0) {
      itens.push({
        assunto: "acesso",
        texto: f.pedidosDeAcesso === 1 ? "1 pessoa pediu acesso ao sistema" : `${f.pedidosDeAcesso} pessoas pediram acesso ao sistema`,
        detalhe: "Escolha a função e libere, ou recuse",
        link: "/administracao/usuarios",
        tom: "atencao",
        agir: true,
      });
    }
  }
  if (escritorio) {
    por(proximasVisitas(f.ordens.filter((o) => adm || (o.donoId !== null && meu(o.donoId))), hoje));
    por(propostasParadas(f.propostas.filter((p) => meu(p.donoId)), hoje));
    por(papeisQueChegaram(f.conferir.filter((p) => pessoa.documentos.has(p.tipo) && (adm || meu(p.donoId)))));
    por(clientesDevendo(f.devendo.filter((c) => meu(c.donoId) && c.tipos.some((t) => pessoa.documentos.has(t))), hoje));
    const projetos = f.projetos.filter((p) => adm || meu(p.donoId) || (engenheiro && p.etapa.papel === "engenheiro"));
    por(foraDoPrazo(projetos, f.agora, hoje));
    por(projetosParados(projetos, f.agora, hoje));
  }
  if (adm || engenheiro) {
    por(faltaMaterial(f.semMaterial, hoje));
    por(aprovadosSemOs(f.aprovados, hoje));
    por(usinasCriticas(f.criticas, hoje));
  }
  // O estoquista vê sempre; o administrador, só quando não há estoquista.
  if (f.estoque && (pessoa.papel === "estoque" || (adm && !f.papeis.has("estoque")))) itens.push(...doEstoque(f.estoque, hoje));

  return itens.sort(
    (a, b) =>
      Number(PRIMEIRO.has(b.assunto)) - Number(PRIMEIRO.has(a.assunto)) ||
      Number(b.agir) - Number(a.agir) ||
      PESO_DO_TOM[a.tom] - PESO_DO_TOM[b.tom],
  );
}

/** As OS de hoje no nome da pessoa. À tarde, a linha fala da próxima, e não da primeira. */
function visitasDeHoje(minhas: OrdemDoDia[], hoje: string, relogio: Date): ItemDoDia | null {
  const deHoje = minhas
    .filter((o) => o.agendadaPara && diaDoRelogio(o.agendadaPara) === hoje)
    .sort((a, b) => a.agendadaPara!.getTime() - b.agendadaPara!.getTime());
  if (!deHoje.length) return null;
  const comum = { assunto: "visita", tom: "normal", agir: true } as const;
  if (deHoje.length === 1) {
    const [o] = deHoje;
    const hora = horaDe(o.agendadaPara!);
    return {
      ...comum,
      texto: `OS hoje${hora ? ` às ${hora}` : ""}: ${nomeDoCliente(o.cliente)}`,
      detalhe: [numeroOs(o.numero), TIPO_ROTULO[o.tipo] ?? o.tipo, o.cidade].filter(Boolean).join(" · "),
      link: `/os/${o.id}`,
    };
  }
  const proxima = deHoje.find((o) => o.agendadaPara! >= relogio && !EM_CAMPO.has(o.status) && horaDe(o.agendadaPara!));
  const quando = proxima
    ? `, a ${proxima === deHoje[0] ? "primeira" : "próxima"} às ${horaDe(proxima.agendadaPara!)} (${nomeDoCliente(proxima.cliente)})`
    : "";
  return {
    ...comum,
    texto: `${deHoje.length} OS hoje${quando}`,
    detalhe: deHoje.map((o) => [horaDe(o.agendadaPara!), nomeDoCliente(o.cliente)].filter(Boolean).join(" ")).join(" · "),
    link: "/os/agenda",
  };
}

/** O dia em que a OS deveria estar resolvida: o marcado ou, sem dia marcado, o prazo. */
function diaLimite(o: OrdemDoDia): string | null {
  const limite = o.agendadaPara ?? o.prazoSla;
  return limite ? diaDoRelogio(limite) : null;
}

function vencida(o: OrdemDoDia, hoje: string): boolean {
  const limite = diaLimite(o);
  if (limite === null || limite >= hoje) return false;
  if (!EM_CAMPO.has(o.status)) return true;
  return distancia(o.iniciadaEm ? diaDe(o.iniciadaEm) : limite, hoje) > DIAS_DE_OBRA;
}

/** A OS da pessoa que passou do dia: não foi feita, ou foi e ninguém concluiu no app. */
function minhasDeOutroDia(minhas: OrdemDoDia[], hoje: string, pessoaId: string): ItemDoDia | null {
  // Esperando peça não depende dela: quem cuida é o escritório.
  const velhas = minhas.filter((o) => o.agendadaPara && o.status !== "aguardando_peca" && vencida(o, hoje));
  if (!velhas.length) return null;
  const [o] = velhas;
  return {
    assunto: "atrasada",
    texto:
      velhas.length === 1
        ? `A OS de ${nomeDoCliente(o.cliente)}, de ${diaMes(diaDoRelogio(o.agendadaPara!))}, continua aberta`
        : `${velhas.length} OS suas de outros dias continuam abertas`,
    detalhe: "Conclua no app, ou peça outra data",
    link: velhas.length === 1 ? `/os/${o.id}` : `/os?tecnico=${pessoaId}`,
    tom: "perigo",
    agir: velhas.some((v) => distancia(diaDoRelogio(v.agendadaPara!), hoje) <= RECENTE),
  };
}

function passaramDoDia(ordens: OrdemDoDia[], hoje: string): ItemDoDia | null {
  const vencidas = ordens.filter((o) => vencida(o, hoje));
  if (!vencidas.length) return null;
  return {
    assunto: "atrasada",
    texto: vencidas.length === 1 ? `1 OS passou do dia: ${nomeDoCliente(vencidas[0].cliente)}` : `${vencidas.length} OS passaram do dia`,
    detalhe: vencidas.length === 1 ? "Remarque com o cliente, ou conclua" : listar(vencidas.map((o) => nomeDoCliente(o.cliente))),
    link: vencidas.length === 1 ? `/os/${vencidas[0].id}` : "/os",
    tom: "perigo",
    agir: vencidas.some((o) => distancia(diaLimite(o)!, hoje) <= RECENTE),
  };
}

/** Sem técnico, sem dia, ou no nome de quem não trabalha mais aqui. */
function esperandoAgenda(ordens: OrdemDoDia[], hoje: string, ativos: ReadonlySet<string>): ItemDoDia | null {
  const esperando = ordens.filter((o) => {
    // A vencida já está em "passaram do dia".
    if ((o.status !== "aberta" && o.status !== "agendada") || vencida(o, hoje)) return false;
    return !o.agendadaPara || !o.responsavelId || !ativos.has(o.responsavelId);
  });
  if (!esperando.length) return null;
  return {
    assunto: "agendar",
    texto: esperando.length === 1 ? `1 OS esperando técnico ou dia: ${nomeDoCliente(esperando[0].cliente)}` : `${esperando.length} OS esperando técnico ou dia`,
    detalhe: esperando.length === 1 ? "Escolha quem vai e quando" : listar(esperando.map((o) => nomeDoCliente(o.cliente))),
    link: esperando.length === 1 ? `/os/${esperando[0].id}` : "/os/agenda",
    tom: "atencao",
    agir: esperando.some((o) => distancia(diaDe(o.criadoEm), hoje) <= 1),
  };
}

const mensagemPronta = (c: { semWhatsapp: boolean }) =>
  c.semWhatsapp ? "Falta o telefone no cadastro do cliente" : "A mensagem do WhatsApp já sai pronta";

/** As visitas do próximo dia de trabalho cujo cliente ainda não foi avisado. */
function proximasVisitas(ordens: OrdemDoDia[], hoje: string): ItemDoDia | null {
  const dias = diasSeguintes(hoje);
  const dia = dias.find((d) => ordens.some((o) => o.agendadaPara && diaDoRelogio(o.agendadaPara) === d));
  const faltam = ordens.filter((o) => o.agendadaPara && diaDoRelogio(o.agendadaPara) === dia && !o.avisado);
  if (!dia || !faltam.length) return null;
  const quando = dia === dias[0] ? "amanhã" : NO_DIA[new Date(`${dia}T00:00:00Z`).getUTCDay()];
  return {
    assunto: "agenda",
    texto: `${faltam.length} OS ${quando}: confirme com ${faltam.length === 1 ? nomeDoCliente(faltam[0].cliente) : "os clientes"}`,
    detalhe: faltam.length === 1 ? mensagemPronta(faltam[0]) : listar(faltam.map((o) => nomeDoCliente(o.cliente))),
    link: faltam.length === 1 ? `/os/${faltam[0].id}` : "/os/agenda",
    tom: "normal",
    agir: false,
  };
}

/** A equipe iria à toa: o estoque não tem o que a OS dos próximos dias vai usar. */
function faltaMaterial(semMaterial: OsSemMaterial[], hoje: string): ItemDoDia | null {
  const proximas = semMaterial.flatMap((o) => {
    const faltam = o.dia ? distancia(hoje, o.dia) : -1;
    return faltam >= 0 && faltam <= VER_FALTA ? [{ ...o, faltam }] : [];
  });
  if (!proximas.length) return null;
  const [o] = proximas;
  const quando =
    o.faltam === 0 ? "hoje" : o.faltam === 1 ? "amanhã" : o.faltam < 7 ? NO_DIA[new Date(`${o.dia}T00:00:00Z`).getUTCDay()] : `em ${diaMes(o.dia!)}`;
  return {
    assunto: "material",
    texto:
      proximas.length === 1
        ? `Falta material para a OS de ${nomeDoCliente(o.cliente)}, ${quando}`
        : `Falta material para ${proximas.length} OS, a primeira ${quando}: ${listar(proximas.map((x) => nomeDoCliente(x.cliente)))}`,
    detalhe: proximas.length === 1 ? `Compre ou remarque: ${materiaisEmTexto(o.falta)}` : "Compre o que falta, ou remarque",
    link: proximas.length === 1 ? `/os/${o.id}` : "/estoque/analise?ver=compras",
    tom: o.faltam <= 1 ? "perigo" : "atencao",
    agir: o.faltam <= RESOLVER_FALTA,
  };
}

function propostasParadas(propostas: PropostaSemResposta[], hoje: string): ItemDoDia | null {
  const paradas = propostas
    .map((p) => ({ ...p, dias: distancia(diaDe(p.vistaEm ?? p.enviadaEm), hoje) }))
    .filter((p) => p.dias >= DIAS_DA_PROPOSTA && p.dias <= PROPOSTA_FRIA)
    .sort((a, b) => Number(b.vistaEm !== null) - Number(a.vistaEm !== null) || a.dias - b.dias);
  if (!paradas.length) return null;
  const comSinal = paradas.map((p) => `${nomeDoCliente(p.cliente)} (${p.vistaEm ? `viu ${haDias(p.dias)}` : "não abriu"})`);
  return {
    assunto: "proposta",
    texto: paradas.length === 1 ? `Proposta sem resposta: ${comSinal[0]}` : `${paradas.length} propostas sem resposta: ${listar(comSinal)}`,
    detalhe: "Ligue ou mande uma mensagem",
    link: paradas.length === 1 ? `/projeto/${paradas[0].projetoId}` : "/propostas",
    tom: "atencao",
    agir: paradas.some((p) => LEMBRAR_PROPOSTA.has(p.dias)),
  };
}

function papeisQueChegaram(papeis: PapelParaConferir[]): ItemDoDia | null {
  if (!papeis.length) return null;
  const projetos = new Set(papeis.map((p) => p.projetoId));
  const [p] = papeis;
  return {
    assunto: "conferir",
    texto:
      papeis.length === 1
        ? `Falta conferir: ${(ROTULO_DOCUMENTO[p.tipo] ?? "documento").toLowerCase()} de ${nomeDoCliente(p.cliente)}`
        : `${papeis.length} papéis que os clientes mandaram faltam conferir`,
    detalhe: "Chegou pelo link do cliente: o projeto só anda depois do aceite",
    link: projetos.size === 1 ? `/documentos/${p.projetoId}#na-pasta` : "/documentos?filtro=conferir",
    tom: "atencao",
    agir: true,
  };
}

function clientesDevendo(devendo: ClienteDevendo[], hoje: string): ItemDoDia | null {
  if (!devendo.length) return null;
  const nunca = devendo.filter((c) => !c.cobradoEm).length;
  const semCobranca = !nunca ? "" : nunca === devendo.length ? ", nenhum cobrado ainda" : `, ${nunca} ainda sem cobrança`;
  const naHora = (c: ClienteDevendo) => {
    const dias = distancia(diaDe(c.cobradoEm ?? c.etapaDesde ?? new Date(0)), hoje);
    return dias >= (c.cobradoEm ? COBRAR_DE_NOVO : 1) && dias <= DIAS_PARADO;
  };
  const [c] = devendo;
  return {
    assunto: "cobrar",
    texto:
      devendo.length === 1
        ? `${nomeDoCliente(c.cliente)} deve documentos${nunca ? ", ainda sem cobrança" : ""}`
        : `${devendo.length} clientes devem documentos${semCobranca}`,
    detalhe: mensagemPronta(devendo.length === 1 ? c : { semWhatsapp: false }),
    link: devendo.length === 1 ? `/documentos/${c.projetoId}` : "/documentos/cobranca",
    tom: "atencao",
    agir: devendo.some(naHora),
  };
}

const passouDoPrazo = (p: ProjetoDoDia, agora: Date) => p.prazoEtapa !== null && p.prazoEtapa.getTime() < agora.getTime();

function foraDoPrazo(projetos: ProjetoDoDia[], agora: Date, hoje: string): ItemDoDia | null {
  const fora = projetos.filter((p) => !p.etapa.terminal && passouDoPrazo(p, agora));
  if (!fora.length) return null;
  const [p] = fora;
  return {
    assunto: "prazo",
    texto: fora.length === 1 ? `${nomeDoCliente(p.cliente)} passou do prazo em ${p.etapa.nome}` : `${fora.length} projetos passaram do prazo da etapa`,
    detalhe: fora.length === 1 ? undefined : listar(fora.map((x) => nomeDoCliente(x.cliente))),
    link: fora.length === 1 ? `/projeto/${p.id}` : "/esteira",
    tom: "perigo",
    agir: fora.some((x) => distancia(diaDe(x.prazoEtapa!), hoje) <= RECENTE),
  };
}

function projetosParados(projetos: ProjetoDoDia[], agora: Date, hoje: string): ItemDoDia | null {
  const parados = projetos
    .filter((p) => !p.etapa.terminal && !passouDoPrazo(p, agora) && agora.getTime() - p.etapaDesde.getTime() >= DIAS_PARADO * DIA)
    .sort((a, b) => a.etapaDesde.getTime() - b.etapaDesde.getTime());
  if (!parados.length) return null;
  const [p] = parados;
  return {
    assunto: "parado",
    texto:
      parados.length === 1
        ? `${nomeDoCliente(p.cliente)} está ${haDias(distancia(diaDe(p.etapaDesde), hoje))} em ${p.etapa.nome}`
        : `${parados.length} projetos parados há ${DIAS_PARADO} dias ou mais`,
    detalhe: parados.length === 1 ? undefined : listar(parados.map((x) => nomeDoCliente(x.cliente))),
    link: parados.length === 1 ? `/projeto/${p.id}` : "/esteira",
    tom: "atencao",
    agir: false,
  };
}

function aprovadosSemOs(aprovados: FatosDoDia["aprovados"], hoje: string): ItemDoDia | null {
  if (!aprovados.length) return null;
  return {
    assunto: "concessionaria",
    texto:
      aprovados.length === 1
        ? `Concessionária aprovou ${nomeDoCliente(aprovados[0].cliente)}: falta a OS de instalação`
        : `${aprovados.length} projetos aprovados pela concessionária sem OS de instalação`,
    detalhe: aprovados.length === 1 ? undefined : listar(aprovados.map((a) => nomeDoCliente(a.cliente))),
    link: "/esteira",
    tom: "atencao",
    agir: aprovados.some((a) => distancia(diaDe(a.desde), hoje) <= RECENTE),
  };
}

function usinasCriticas(criticas: FatosDoDia["criticas"], hoje: string): ItemDoDia | null {
  if (!criticas.length) return null;
  const novas = criticas.filter((u) => distancia(diaDe(u.abertoEm), hoje) <= 1).length;
  const resto = novas && novas < criticas.length ? `, ${novas} desde ontem` : "";
  return {
    assunto: "usina",
    texto: criticas.length === 1 ? `Alerta crítico: ${criticas[0].nome}` : `${criticas.length} usinas com alerta crítico${resto}`,
    detalhe: criticas.length === 1 ? undefined : listar(criticas.map((u) => u.nome)),
    link: "/alertas?sev=critico",
    tom: "perigo",
    agir: novas > 0,
  };
}

function doEstoque(e: EstoqueDoDia, hoje: string): ItemDoDia[] {
  const itens: ItemDoDia[] = [];
  if (e.separar.ordens > 0) {
    itens.push({
      assunto: "separar",
      texto: `Separar o material de ${e.separar.ordens} OS de hoje`,
      detalhe: listar(e.separar.materiais, 4),
      link: "/estoque/analise?ver=compras",
      tom: "normal",
      agir: true,
    });
  }
  if (e.comprar.length) {
    const limite = somarDias(hoje, RECENTE);
    itens.push({
      assunto: "compra",
      texto: `Hora de comprar ${e.comprar.length === 1 ? "" : `${e.comprar.length} itens: `}${listar(e.comprar.map((c) => c.nome))}`,
      detalhe: "Conta o que as OS abertas vão usar e o mínimo de cada item",
      link: "/estoque/analise?ver=compras",
      tom: "atencao",
      // Saldo negativo é contagem para acertar, e não falta marcada: não toca por isso.
      agir: e.comprar.some((c) => c.saldo >= 0 && c.faltaEm !== null && c.faltaEm <= limite),
    });
  }
  if (e.rascunhos.length) {
    itens.push({
      assunto: "nota",
      texto: e.rascunhos.length === 1 ? "1 entrada esperando conferência" : `${e.rascunhos.length} entradas esperando conferência`,
      detalhe: "O material só entra no saldo depois de lançar",
      link: "/estoque/entradas",
      tom: "atencao",
      agir: e.rascunhos.some((r) => distancia(diaDe(r), hoje) <= RECENTE),
    });
  }
  if (e.negativos > 0) {
    itens.push({
      assunto: "saldo",
      texto: e.negativos === 1 ? "1 item com saldo negativo" : `${e.negativos} itens com saldo negativo`,
      detalhe: "Falta lançar uma entrada, ou contar de novo",
      link: "/estoque?filtro=negativo",
      tom: "atencao",
      agir: false,
    });
  }
  return itens;
}

// ----------------------------------------------------------- o aviso da manhã

/** O que cabe na notificação aberta, sem cortar no meio de uma frase. */
const CABE = 280;

function juntar(itens: ItemDoDia[]): string {
  const textos = itens.map((i) => i.texto);
  let texto = textos[0];
  let usados = 1;
  while (usados < textos.length && `${texto} · ${textos[usados]}`.length <= CABE) texto = `${texto} · ${textos[usados++]}`;
  const resto = textos.length - usados;
  return resto ? `${texto} · e mais ${resto}` : texto;
}

/**
 * O aviso do começo do dia, um por pessoa. Nulo quando não é hora, ou quando não
 * há por que tocar o celular:
 *
 * - de terça a sexta, só se alguma coisa pede ação hoje;
 * - na segunda, com qualquer item: é o dia de olhar o que ficou parado;
 * - no fim de semana, só para quem tem OS no dia.
 */
export function resumoDaManha(itens: ItemDoDia[], agora: Date): { titulo: string; texto: string; link: string } | null {
  const relogio = relogioDe(agora);
  const hora = relogio.getUTCHours();
  if (hora < 6 || hora >= 12) return null;
  const semana = relogio.getUTCDay();
  const folga = semana === 0 || semana === 6;
  const valem = folga ? itens.filter((i) => i.assunto === "visita") : itens;
  if (!valem.length) return null;
  if (!folga && semana !== 1 && !valem.some((i) => i.agir)) return null;
  return {
    titulo: `O seu dia, ${SEMANA[semana]} ${diaMes(diaDoRelogio(relogio))}`,
    texto: juntar(valem),
    link: valem.length === 1 ? valem[0].link : "/",
  };
}

// ------------------------------------------------------------------ a vigia

const ABRE = 8;
const FECHA = 18;

/** Horas de expediente entre dois instantes: segunda a sexta, das 8h às 18h, em Sergipe. */
export function horasUteis(de: Date, ate: Date): number {
  const inicio = relogioDe(de).getTime();
  const fim = relogioDe(ate).getTime();
  let total = 0;
  for (let dia = Math.floor(inicio / DIA) * DIA; dia < fim; dia += DIA) {
    const semana = new Date(dia).getUTCDay();
    if (semana === 0 || semana === 6) continue;
    total += Math.max(0, Math.min(fim, dia + FECHA * HORA) - Math.max(inicio, dia + ABRE * HORA));
  }
  return total / HORA;
}

/** Dia de semana, das 9h às 18h: a hora em que alguém pode abrir o Chrome e resolver. */
export function noExpediente(agora: Date): boolean {
  const r = relogioDe(agora);
  const semana = r.getUTCDay();
  return semana >= 1 && semana <= 5 && r.getUTCHours() >= 9 && r.getUTCHours() < FECHA;
}

/** Mais de um dia de trabalho sem ler o portal da concessionária: a aba fechou ou a conta saiu. */
export const HORAS_SEM_LEITURA = 12;

/** A noite sozinha nunca chega a 24 h: a conta parou de coletar de verdade. Conta nova conta de quando foi criada. */
export function portalParado(desde: Date, agora: Date): boolean {
  return agora.getTime() - desde.getTime() > LIMITES.portalMs;
}

const NO_SERVIDOR: Record<string, { titulo: string; fazer: string }> = {
  coletor: {
    titulo: "A rotina de hora em hora teve problema",
    fazer: "Enquanto isso, usina parada pode não virar alerta.",
  },
  "backup local": {
    titulo: "A cópia de segurança do banco parou",
    fazer: "Se o servidor quebrar hoje, o que entrou desde então se perde.",
  },
  "backup no Drive": {
    titulo: "A cópia de segurança não está indo para o Drive",
    fazer: "A cópia que existe está só no próprio servidor.",
  },
  "anexos esperando o Drive": {
    titulo: "Fotos e documentos não estão chegando ao Drive",
    fazer: "Estão guardados no servidor, sem se perder, mas o disco vai enchendo.",
  },
  "avisos no celular": {
    titulo: "Aviso não está tocando no celular da equipe",
    fazer: "OS nova ou remarcada só aparece no sino do site e ao abrir o app.",
  },
  disco: {
    titulo: "O disco do servidor está quase cheio",
    fazer: "Limpe antes que o banco pare de gravar.",
  },
};

/** O problema do servidor em palavras de quem cuida da empresa, e não do servidor. */
export function avisoDoServidor(v: Verificacao): { titulo: string; texto: string } {
  const conhecido = NO_SERVIDOR[v.nome];
  const detalhe = `${v.detalhe.charAt(0).toUpperCase()}${v.detalhe.slice(1)}.`;
  return conhecido ? { titulo: conhecido.titulo, texto: `${detalhe} ${conhecido.fazer}` } : { titulo: `Atenção no servidor: ${v.nome}`, texto: detalhe };
}

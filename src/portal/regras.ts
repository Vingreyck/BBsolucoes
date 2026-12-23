/**
 * O acompanhamento do cliente (`/acompanhar/<token>`): a esteira contada para
 * quem comprou, e o que falta da parte dele.
 *
 * A esteira tem onze etapas com nome de trabalho interno ("Aguardando OS de
 * vistoria"). O cliente vê nove passos, em palavras dele. Sem banco: quem lê é
 * `portal.ts`, e as contas daqui o `testar-regras.ts` confere.
 */

import { primeiroNome } from "../documentos/cobranca";

export type ChavePasso =
  | "proposta"
  | "visita"
  | "documentos"
  | "contrato"
  | "projeto"
  | "aprovacao"
  | "instalacao"
  | "ligacao"
  | "gerando";

const PASSOS: { chave: ChavePasso; nome: string; etapas: string[] }[] = [
  { chave: "proposta", nome: "Proposta", etapas: ["lead"] },
  { chave: "visita", nome: "Visita técnica", etapas: ["aguardando_vistoria", "vistoria_tecnica"] },
  { chave: "documentos", nome: "Seus documentos", etapas: ["documentacao"] },
  { chave: "contrato", nome: "Contrato", etapas: ["contrato"] },
  { chave: "projeto", nome: "Projeto de engenharia", etapas: ["projeto"] },
  { chave: "aprovacao", nome: "Aprovação da concessionária", etapas: ["aprovacao_concessionaria"] },
  { chave: "instalacao", nome: "Instalação", etapas: ["execucao"] },
  { chave: "ligacao", nome: "Vistoria e troca do medidor", etapas: ["pedido_vistoria"] },
  { chave: "gerando", nome: "Usina ligada", etapas: ["monitoramento", "pos_venda"] },
];

export interface EtapaDaEsteira {
  id: string;
  slug: string;
  ordem: number;
}

export interface PassoNaTela {
  chave: ChavePasso;
  nome: string;
  situacao: "feito" | "agora" | "depois";
  /** Quando terminou. Nulo se ainda não, ou se ninguém registrou. */
  feitoEm: Date | null;
}

/**
 * Em que passo do cliente cada etapa cai. A esteira é dado e pode ganhar etapa
 * nova: a que não está na lista fica no passo da conhecida que vem antes dela.
 */
function passoDeCadaEtapa(etapas: EtapaDaEsteira[]): Map<string, number> {
  const conhecidos = new Map(PASSOS.flatMap((p, i) => p.etapas.map((slug) => [slug, i] as const)));
  const mapa = new Map<string, number>();
  let ultimo = 0;
  for (const e of [...etapas].sort((a, b) => a.ordem - b.ordem)) {
    ultimo = conhecidos.get(e.slug) ?? ultimo;
    mapa.set(e.id, ultimo);
  }
  return mapa;
}

/**
 * A linha do tempo. O dia de cada passo é o da última vez que o projeto passou
 * dele: se voltou para acertar algo e andou de novo, vale a segunda.
 */
export function linhaDoTempo(d: {
  /** Todas, inclusive as desativadas: o histórico antigo aponta para elas. */
  etapas: EtapaDaEsteira[];
  etapaAtualId: string;
  eventos: { deId: string | null; paraId: string; quando: Date }[];
  concluido?: boolean;
}): { passos: PassoNaTela[]; atual: number } {
  const passoDa = passoDeCadaEtapa(d.etapas);
  const atual = passoDa.get(d.etapaAtualId) ?? 0;
  const eventos = [...d.eventos].sort((a, b) => a.quando.getTime() - b.quando.getTime());
  const passos = PASSOS.map(({ chave, nome }, i): PassoNaTela => {
    const feito = i < atual || (i === atual && Boolean(d.concluido) && i === PASSOS.length - 1);
    let feitoEm: Date | null = null;
    if (feito) {
      for (const e of eventos) {
        const de = e.deId ? passoDa.get(e.deId) : undefined;
        const para = passoDa.get(e.paraId);
        if (de !== undefined && para !== undefined && de <= i && para > i) feitoEm = e.quando;
      }
    }
    return { chave, nome, situacao: feito ? "feito" : i === atual ? "agora" : "depois", feitoEm };
  });
  return { passos, atual };
}

const DIAS = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
const MESES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

/** "quinta-feira, 26 de dezembro, às 14h30". O relógio de parede traz a hora local nos campos UTC. */
export function visitaPorExtenso(relogio: Date): string {
  const min = relogio.getUTCMinutes();
  const hora = `${relogio.getUTCHours()}h${min ? String(min).padStart(2, "0") : ""}`;
  return `${DIAS[relogio.getUTCDay()]}, ${relogio.getUTCDate()} de ${MESES[relogio.getUTCMonth()]}, às ${hora}`;
}

export interface Situacao {
  situacao: "em_andamento" | "pausado" | "cancelado" | "concluido";
  passo: ChavePasso;
  /** Falta documento ou dado que só o cliente tem. */
  faltaDoCliente: boolean;
  /** O contrato já foi mandado e ainda não voltou assinado. */
  contratoParaAssinar: boolean;
  /** O contrato assinado chegou, e o escritório ainda não conferiu. */
  contratoConferindo: boolean;
  propostaEnviada: boolean;
  /** A visita ou a instalação deste passo: marcada, acontecendo, ou nenhuma. */
  visita: "marcada" | "acontecendo" | null;
  /** "Energisa Sergipe", quando se sabe qual é. */
  concessionaria: string | null;
  /** "10/12/2026": quando o projeto foi para a concessionária. */
  enviadoEm: string | null;
}

/** A frase grande do topo: o que está acontecendo e de quem é a vez. */
export function oQueAcontece(s: Situacao): { titulo: string; texto: string; suaVez: boolean } {
  const dela = s.concessionaria ? `a ${s.concessionaria}` : "a concessionária";
  const empresa = (titulo: string, texto: string) => ({ titulo, texto, suaVez: false });
  const cliente = (titulo: string, texto: string) => ({ titulo, texto, suaVez: true });

  if (s.situacao === "cancelado") {
    return empresa("Este projeto foi encerrado", "Se isso não está certo, fale com a gente.");
  }
  if (s.situacao === "pausado") {
    return empresa("O seu projeto está em pausa", "Quando ele voltar a andar, você vê aqui.");
  }
  switch (s.passo) {
    case "proposta":
      return s.propostaEnviada
        ? cliente("A sua proposta está com você", "Leu e gostou? Avise a gente para marcar a visita técnica.")
        : empresa("Estamos preparando a sua proposta", "Assim que ficar pronta, ela chega no seu WhatsApp.");
    case "visita":
      if (s.visita === "acontecendo") return empresa("O técnico está a caminho ou no local", "É a visita para conferir o telhado e o padrão de energia.");
      return s.visita === "marcada"
        ? empresa("A visita técnica está marcada", "Vamos fotografar o telhado, o quadro e o padrão de energia. Deixe uma conta de luz à mão.")
        : empresa("Vamos marcar a visita técnica", "Um técnico confere o telhado e o padrão de energia. Combinamos o dia com você.");
    case "documentos":
      return s.faltaDoCliente
        ? cliente("Falta a sua parte", "Mande o que está na lista abaixo para o projeto seguir. Foto pelo celular serve.")
        : empresa("Recebemos os seus documentos", "Estamos conferindo tudo para preparar o contrato.");
    case "contrato":
      if (s.contratoParaAssinar) {
        return cliente(
          "O contrato está pronto para assinar",
          "Leia, assine e mande de volta por aqui. Vale assinar à mão e fotografar todas as páginas, ou assinar pelo gov.br.",
        );
      }
      if (s.contratoConferindo) {
        return s.faltaDoCliente
          ? cliente("Recebemos o seu contrato", "Estamos conferindo a assinatura. Enquanto isso, mande o que está na lista abaixo.")
          : empresa("Recebemos o seu contrato", "Estamos conferindo a assinatura. Com tudo certo, começamos o projeto da sua usina.");
      }
      return s.faltaDoCliente
        ? cliente("Falta a sua parte", "Mande o que está na lista abaixo para prepararmos o seu contrato.")
        : empresa("Estamos preparando o seu contrato", "Assim que ficar pronto, mandamos para você assinar.");
    case "projeto":
      return empresa("Estamos fazendo o projeto da sua usina", "O engenheiro prepara o projeto elétrico e os papéis que a concessionária exige.");
    case "aprovacao":
      return empresa(
        "O projeto está com a concessionária",
        `${s.enviadoEm ? `Enviamos em ${s.enviadoEm}. ` : ""}Agora ${dela} precisa aprovar. Com a aprovação, marcamos a instalação.`,
      );
    case "instalacao":
      if (s.visita === "acontecendo") return empresa("A equipe está a caminho ou no local", "É o dia da instalação da sua usina.");
      return s.visita === "marcada"
        ? empresa("A instalação está marcada", "No dia, alguém precisa estar em casa para receber a equipe.")
        : empresa("Projeto aprovado: vamos marcar a instalação", "Combinamos o dia com você.");
    case "ligacao":
      return empresa(
        "A instalação terminou",
        `Falta ${dela} fazer a vistoria e trocar o medidor. É o último passo antes de ligar a usina.`,
      );
    case "gerando":
      return empresa("A sua usina está ligada", "Nós acompanhamos a geração dela todos os dias.");
  }
}

/**
 * O que pedir na página. Parte do que falta na pasta (a mesma regra da cobrança
 * da equipe), com dois cuidados:
 *
 * - o contrato só é pedido depois de mandado: antes, o cliente não tem o que assinar;
 * - o comprovante de pagamento espera o contrato voltar assinado e ser conferido.
 */
export function pedidosDoPortal(falta: string[], contratoMandado: boolean, conferindoContrato = false): string[] {
  const faltaContrato = conferindoContrato || falta.includes("contrato");
  return falta.filter((t) => (t === "contrato" ? contratoMandado : t === "recibo" ? !faltaContrato : true));
}

/**
 * Documento que o cliente devolve assinado. O que ele manda por aqui é a via
 * assinada, mas só passa a valer quando alguém do escritório abre e aceita.
 */
export function voltaAssinado(tipo: string): boolean {
  return tipo === "contrato" || tipo === "procuracao" || tipo === "declaracao";
}

/** A mensagem que leva o link pela primeira vez. */
export function mensagemDoAcompanhamento(d: { cliente: string; empresa: string; link: string }): string {
  const nome = primeiroNome(d.cliente);
  return [
    `Olá${nome ? `, ${nome}` : ""}! Aqui é da ${d.empresa}. Por este link você acompanha cada passo do seu projeto de energia solar e manda os documentos quando precisar:`,
    d.link,
    "",
    "Guarde esta mensagem: o link é só seu e vale até a usina estar ligada.",
  ].join("\n");
}

/** A mensagem quando o documento que ele mandou não serviu. */
export function mensagemDeDevolucao(d: { cliente: string; empresa: string; documento: string; motivo: string; link: string }): string {
  const nome = primeiroNome(d.cliente);
  return [
    `Olá${nome ? `, ${nome}` : ""}! Aqui é da ${d.empresa}. Recebemos o que você mandou (${d.documento.toLowerCase()}), mas precisamos que envie de novo:`,
    d.motivo,
    "",
    "É só mandar por este link:",
    d.link,
    "",
    "Obrigado!",
  ].join("\n");
}

/** O que a página responde depois de um envio. Só código no endereço: texto vindo de fora não aparece. */
export const RESPOSTAS = {
  ok: { ok: true, texto: "Recebemos. Obrigado! Vamos conferir e avisamos se faltar algo." },
  parte: { ok: false, texto: "Recebemos uma parte dos arquivos. Veja abaixo o que já chegou e mande o resto de novo." },
  dados: { ok: true, texto: "Dados salvos. Obrigado!" },
  vazio: { ok: false, texto: "Escolha a foto ou o arquivo antes de enviar." },
  grande: { ok: false, texto: "O arquivo é grande demais. O limite é 20 MB cada, e 40 MB por envio. Mande menos páginas por vez." },
  muitos: { ok: false, texto: "São muitos arquivos de uma vez. Mande até 12 por envio." },
  formato: { ok: false, texto: "Não reconhecemos este arquivo. Mande uma foto ou um PDF." },
  tipo: { ok: false, texto: "Este documento não está sendo pedido agora. Atualize a página e tente de novo." },
  limite: { ok: false, texto: "Você já mandou muitos arquivos hoje. Se faltar algum, fale com a gente." },
  espera: { ok: false, texto: "Muitas tentativas seguidas. Espere alguns minutos e tente de novo." },
  fora: { ok: false, texto: "Não conseguimos guardar o arquivo agora. Tente de novo em alguns minutos ou mande pelo WhatsApp." },
  parado: { ok: false, texto: "Este projeto não está recebendo documentos agora. Fale com a gente." },
  cpf: { ok: false, texto: "Confira o número do documento: ele não é válido." },
  cep: { ok: false, texto: "Confira o CEP: ele tem 8 números." },
  endereco: { ok: false, texto: "Preencha a rua, o número e o bairro." },
  conferir: { ok: false, texto: "Não conseguimos salvar estes dados sozinhos. Avisamos a equipe, que vai falar com você." },
} as const;

export type CodigoDoPortal = keyof typeof RESPOSTAS;

export function respostaDoPortal(codigo: string | undefined): { ok: boolean; texto: string } | null {
  return codigo && Object.hasOwn(RESPOSTAS, codigo) ? RESPOSTAS[codigo as CodigoDoPortal] : null;
}

export const MOTIVOS_DE_DEVOLUCAO = [
  "A foto ficou tremida ou escura. Tire de novo com boa luz.",
  "Está cortado. Mande o documento inteiro, com as quatro pontas aparecendo.",
  "Falta uma parte: mande frente e verso, ou todas as páginas.",
  "Não é este documento. Confira o que foi pedido.",
  "Falta a assinatura.",
];

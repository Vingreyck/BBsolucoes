import { primeiroNome } from "@/documentos/cobranca";
import { somarDias } from "@/estoque/analise";

/**
 * O aviso da visita ao cliente, pronto para o WhatsApp. Só o texto: quem envia
 * é a pessoa, que ainda pode mexer antes.
 */

const DIA = 86_400_000;
const SEMANA = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];

/** O serviço nas palavras do cliente. */
const SERVICO: Record<string, string> = {
  instalacao: "a instalação do seu sistema solar",
  preventiva: "a manutenção do seu sistema solar",
  corretiva: "o atendimento do seu sistema solar",
  limpeza: "a limpeza dos painéis solares",
  garantia: "o atendimento em garantia do seu sistema solar",
  vistoria: "a vistoria do local",
};

export interface AvisoDaVisita {
  cliente: { nome: string; tipo: string };
  empresa: string;
  tipo: string;
  tecnico: string | null;
}

const diaDoRelogio = (d: Date) => d.toISOString().slice(0, 10);

/** "Maria José da Silva" → "Maria Silva". */
export function nomeCurto(nome: string): string {
  const partes = nome.trim().split(/\s+/);
  return partes.length > 2 ? `${partes[0]} ${partes[partes.length - 1]}` : partes.join(" ");
}

/** "hoje às 08:00", "amanhã, quinta-feira, 24/12, às 08:00", "no sábado, 26/12". Sem hora marcada, só o dia. */
export function quandoSera(agendadaPara: Date, agora: Date): string {
  const dia = diaDoRelogio(agendadaPara);
  const hora = agendadaPara.toISOString().slice(11, 16);
  const as = hora === "00:00" ? "" : `às ${hora}`;
  const faltam = Math.round((Date.parse(dia) - Date.parse(diaDoRelogio(agora))) / DIA);
  if (faltam === 0) return ["hoje", as].filter(Boolean).join(" ");
  const semana = agendadaPara.getUTCDay();
  const nome = `${SEMANA[semana]}, ${dia.slice(8, 10)}/${dia.slice(5, 7)}`;
  const quando = faltam === 1 ? `amanhã, ${nome}` : `${semana === 0 || semana === 6 ? "no" : "na"} ${nome}`;
  return [quando, as].filter(Boolean).join(", ");
}

const ola = (cliente: AvisoDaVisita["cliente"]) => (cliente.tipo === "pj" ? "Olá!" : `Olá, ${primeiroNome(cliente.nome)}!`);

/**
 * A confirmação da visita marcada. `agendadaPara` e `agora` são relógio de
 * parede (a hora local nos campos UTC); `link`, o acompanhamento do projeto.
 */
export function mensagemDaVisita(v: AvisoDaVisita & { agendadaPara: Date; link?: string | null }, agora: Date): string {
  const servico = SERVICO[v.tipo] ?? "a visita";
  const quem = v.tecnico ? `, com ${nomeCurto(v.tecnico)}` : "";
  const texto =
    `${ola(v.cliente)} Aqui é da ${v.empresa}. Passando para confirmar: ${servico} será ${quandoSera(v.agendadaPara, agora)}${quem}. ` +
    "Vai ter alguém aí para receber?";
  return v.link ? `${texto}\n\nO andamento do seu projeto fica aqui: ${v.link}` : texto;
}

/** O técnico saiu para o local. */
export function mensagemACaminho(v: AvisoDaVisita): string {
  const servico = SERVICO[v.tipo] ?? "a visita";
  return `${ola(v.cliente)} ${v.tecnico ? `${nomeCurto(v.tecnico)}, da ${v.empresa},` : `A equipe da ${v.empresa}`} está a caminho para ${servico}.`;
}

/** Os dias que o escritório confirma hoje: amanhã; na sexta e no sábado, até a segunda. */
export function diasSeguintes(hoje: string): string[] {
  const semana = new Date(`${hoje}T00:00:00Z`).getUTCDay();
  const quantos = semana === 5 ? 3 : semana === 6 ? 2 : 1;
  return Array.from({ length: quantos }, (_, i) => somarDias(hoje, i + 1));
}

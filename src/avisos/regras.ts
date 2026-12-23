/**
 * Os avisos por função: o que dizer, para quem, e quando pode tocar o celular.
 *
 * Sem banco e sem rede — quem grava é `avisos.ts` e quem manda é `despacho.ts`.
 * Aqui ficam as contas, que o `testar-regras.ts` confere.
 *
 * A ideia: cada um fica sabendo quando chega trabalho **dele**. Avisar todo mundo
 * de tudo é o mesmo que não avisar — em uma semana ninguém olha mais o sino.
 */

export type TipoAviso =
  | "etapa"
  | "os"
  | "proposta"
  | "documento"
  | "estoque"
  | "coleta"
  | "prazo"
  | "resumo"
  | "acesso";

/** O que fazer quando o projeto chega em cada etapa. */
const PEDIDO_DA_ETAPA: Record<string, string> = {
  lead: "Monte a proposta e combine com o cliente.",
  aguardando_vistoria: "Abra a OS de vistoria técnica: o projeto anda sozinho.",
  documentacao: "Veja o que falta na pasta e peça ao cliente.",
  contrato: "Gere o contrato e mande para o cliente assinar.",
  projeto: "Monte o projeto elétrico e envie à concessionária.",
  aprovacao_concessionaria: "Acompanhe a resposta da concessionária.",
  pedido_vistoria: "Peça a vistoria à concessionária.",
  monitoramento: "Confira se a usina já aparece no monitoramento.",
  pos_venda: "Combine com o cliente a conferência das próximas contas de luz.",
};

/** "Automático: o contrato voltou assinado." → "O contrato voltou assinado."; "#0012 concluída" → "OS #0012 concluída." */
function motivoLegivel(observacao: string | null | undefined): string | null {
  const m = observacao?.replace(/^Automático:\s*/i, "").replace(/^#(?=\d)/, "OS #").trim();
  if (!m) return null;
  const frase = m.charAt(0).toUpperCase() + m.slice(1);
  return /[.!?…]$/.test(frase) ? frase : `${frase}.`;
}

/** O aviso de que o projeto chegou numa etapa: por que chegou e o que fazer agora. */
export function textoDaEtapa(d: {
  cliente: string;
  etapa: { slug: string; nome: string };
  direcao: "avancar" | "voltar";
  observacao?: string | null;
  /** Troca o pedido da etapa: na de técnico, ele depende da OS. */
  pedido?: string | null;
}): { titulo: string; texto: string } {
  const motivo = motivoLegivel(d.observacao);
  const pedido = d.pedido ?? PEDIDO_DA_ETAPA[d.etapa.slug] ?? null;
  if (d.direcao === "voltar") {
    return {
      titulo: `${d.cliente} voltou para ${d.etapa.nome}`,
      texto: [motivo ?? "Veja no histórico do projeto o que precisa ser acertado.", d.pedido].filter(Boolean).join(" "),
    };
  }
  return { titulo: `${d.cliente}: ${d.etapa.nome}`, texto: [motivo, pedido].filter(Boolean).join(" ") };
}

/**
 * O pedido da etapa que é do técnico (vistoria e execução). Com o técnico já
 * escolhido não há o que pedir; sem ele, ou sem OS, falta alguém escolher.
 */
export function pedidoDaOs(slug: string, os: { numero: string; temTecnico: boolean } | null): string {
  if (os?.temTecnico) return `A ${os.numero} já está com o técnico.`;
  if (os) return `Falta escolher o técnico da ${os.numero}.`;
  return slug === "execucao" ? "Abra a OS de instalação e escolha o técnico." : "Abra a OS de vistoria e escolha o técnico.";
}

export interface Pessoa {
  id: string;
  papel: string;
}

/**
 * Quem fica sabendo que o projeto chegou na etapa.
 *
 * - **celular**: quem tem o que fazer. É o responsável pelo projeto, se a etapa é
 *   da função dele (a venda é dele, e não dos outros vendedores); senão, todos
 *   daquela função. Função sem ninguém cai no administrador: aviso que não chega
 *   a ninguém é projeto parado. Na etapa de técnico, ele já soube pela própria
 *   OS; se falta a OS ou o técnico dela, quem escolhe é o administrador.
 * - **sino**: o responsável pelo projeto, quando a etapa é de outra função. Ele
 *   só precisa saber em que pé está.
 *
 * Quem moveu o projeto não é avisado do que acabou de fazer.
 */
export function quemAvisar(d: {
  papel: string | null;
  /** Só gente ativa e aprovada. */
  equipe: Pessoa[];
  responsavelId: string | null;
  quemMoveu: string | null;
  /** Outras pessoas que precisam saber (a equipe da etapa que a concessionária reprovou). */
  tambem?: string[];
  /** Só na etapa de técnico: a OS aberta do projeto. */
  os?: { responsavelId: string | null } | null;
}): { celular: string[]; sino: string[] } {
  const ativos = new Map(d.equipe.map((p) => [p.id, p.papel]));
  const daFuncao = (papel: string) => d.equipe.filter((p) => p.papel === papel).map((p) => p.id);

  let celular: string[];
  if (d.papel === "tecnico") {
    celular = d.os?.responsavelId && ativos.has(d.os.responsavelId) ? [] : daFuncao("adm");
  } else if (d.papel && d.responsavelId && ativos.get(d.responsavelId) === d.papel) {
    celular = [d.responsavelId];
  } else {
    celular = d.papel ? daFuncao(d.papel) : [];
    if (!celular.length) celular = daFuncao("adm");
  }
  const vale = (id: string) => ativos.has(id) && id !== d.quemMoveu;
  celular = [...new Set([...celular, ...(d.tambem ?? [])])].filter(vale);
  const dono = d.responsavelId;
  return { celular, sino: dono && vale(dono) && !celular.includes(dono) ? [dono] : [] };
}

/** Das 7h às 20h, em Sergipe. O aviso da noite espera a manhã, e o sino já mostra. */
export function podeTocar(agora = new Date()): boolean {
  const hora = (agora.getUTCHours() + 21) % 24; // UTC-3, sem horário de verão
  return hora >= 7 && hora < 20;
}

export interface ParaOCelular {
  usuarioId: string;
  titulo: string;
  texto: string;
  tipo: string;
  projetoId: string | null;
  ordemServicoId: string | null;
}

export interface Toque {
  usuarioId: string;
  titulo: string;
  corpo: string;
  dados: Record<string, string>;
}

/** Até dois avisos vão separados; de três em diante viram um só. */
const MAXIMO_SEPARADOS = 2;

/**
 * Junta o que vai para a mesma pessoa. De manhã saem de uma vez os avisos da
 * noite: cinco toques seguidos fazem a pessoa desligar as notificações do app.
 */
export function juntarPorPessoa(avisos: ParaOCelular[]): Toque[] {
  const porPessoa = new Map<string, ParaOCelular[]>();
  for (const a of avisos) porPessoa.set(a.usuarioId, [...(porPessoa.get(a.usuarioId) ?? []), a]);

  const toques: Toque[] = [];
  for (const [usuarioId, lista] of porPessoa) {
    if (lista.length <= MAXIMO_SEPARADOS) {
      for (const a of lista) {
        toques.push({
          usuarioId,
          titulo: a.titulo,
          corpo: a.texto,
          dados: {
            tipo: a.ordemServicoId ? "os" : a.projetoId ? "projeto" : a.tipo,
            // Com o `osId` o app abre direto na ordem de serviço.
            ...(a.ordemServicoId ? { osId: a.ordemServicoId } : {}),
            ...(a.projetoId ? { projetoId: a.projetoId } : {}),
          },
        });
      }
      continue;
    }
    const mostra = lista.slice(0, 3).map((a) => a.titulo);
    const resto = lista.length - mostra.length;
    toques.push({
      usuarioId,
      titulo: `${lista.length} avisos novos no Selebi`,
      corpo: mostra.join(" · ") + (resto > 0 ? ` e mais ${resto}` : ""),
      dados: { tipo: "avisos" },
    });
  }
  return toques;
}

/** "agora", "há 5 min", "há 3 h", "ontem", "há 4 dias" — a idade do aviso na lista. */
export function idadeDoAviso(quando: Date, agora = new Date()): string {
  const min = Math.floor((agora.getTime() - quando.getTime()) / 60_000);
  if (min < 1) return "agora";
  if (min < 60) return `há ${min} min`;
  // O dia vira à meia-noite de Sergipe, e não a cada 24 h.
  const dia = (d: Date) => Math.floor((d.getTime() - 3 * 3_600_000) / 86_400_000);
  const dias = dia(agora) - dia(quando);
  if (dias === 0) return `há ${Math.floor(min / 60)} h`;
  if (dias === 1) return "ontem";
  return `há ${dias} dias`;
}

/**
 * Só caminho de dentro do site. O link do aviso vira um redirecionamento, e um
 * endereço de fora ali levaria a pessoa para onde alguém quisesse.
 */
export function linkInterno(link: string | null | undefined): string | null {
  return link && /^\/(?![/\\])[\w\-./?=&%#~]*$/.test(link) ? link : null;
}

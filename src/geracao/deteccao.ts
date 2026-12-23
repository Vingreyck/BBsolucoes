/**
 * A regra da detecção de usina parada, rendendo pouco ou muda — sem banco, para
 * o `testar-regras.ts` conferir. Quem lê e grava é `collectors/detectar.ts`.
 *
 * O método compara cada usina com ela mesma e com as vizinhas, nunca com a
 * potência do cadastro (36 das 136 usinas tinham a potência errada por mil):
 *
 *   1. O padrão da usina é a mediana da geração dos dias em que ela gerou.
 *   2. O clima do dia é a mediana, entre todas, de "quanto gerou ÷ o seu
 *      padrão". Dia nublado cai para todo mundo junto.
 *   3. Usina que zerou num dia em que as vizinhas geraram está parada.
 *
 * Três cuidados que faltavam e davam alarme falso ou silêncio:
 *
 * - **Só se julga dia fechado.** A Growatt relê cada usina a cada 3 ou 4 horas:
 *   às 10h, quem foi lida às 6h tem zero e quem foi lida às 9h tem 5 kWh. Julgar
 *   o dia pela metade chamava a primeira de parada. Agora só vale a leitura
 *   feita depois do pôr do sol daquele dia.
 * - **O alerta se fecha sozinho** quando a leitura é corrigida ou quando a usina
 *   volta a gerar normalmente por alguns dias. Antes ficava aberto para sempre,
 *   e a tela enchia de problema que já tinha passado.
 * - **Usina que parou de mandar leitura também é achado.** Antes ela só sumia da
 *   conta, e ninguém ficava sabendo.
 */

/** Abaixo disto o dia foi ruim para todo mundo e não dá para julgar ninguém. */
export const FATOR_DIA_MINIMO = 0.35;

/** Fração do esperado abaixo da qual a usina conta como rendendo pouco. */
export const LIMITE_BAIXA = 0.4;

/** Uma usina precisa de pelo menos isto de histórico para ter padrão confiável. */
export const DIAS_MINIMOS = 7;

/**
 * "Praticamente sem geração" é gerar em no máximo esta fração dos dias. Sem o
 * teto, a usina nova com 6 dias bons e 1 ruim caía aqui e virava OS sozinha.
 */
export const FRACAO_SEM_GERACAO = 0.3;

/**
 * Dias de carência após a instalação antes de começar a cobrar geração.
 *
 * Entre a data que consta como instalação e a usina de fato produzindo há
 * comissionamento, vistoria e troca de medidor. Julgar nesse intervalo gera
 * alarme falso justamente com o cliente mais recente.
 */
export const CARENCIA_DIAS = 5;

/** Dias bons seguidos, no fim da série, para o alerta anterior se fechar. */
export const DIAS_PARA_FECHAR = 3;

/** Dias sem nenhuma leitura para a usina contar como muda. */
export const DIAS_SEM_LEITURA = 3;

export type TipoDeAnomalia = "offline" | "geracao_baixa";

export interface LeituraDoDia {
  usinaId: string;
  /** AAAA-MM-DD */
  dia: string;
  kwh: number;
  /** Quando o portal foi lido: diz se o dia já tinha terminado. */
  coletadaEm: Date;
}

export interface UsinaObservada {
  id: string;
  /** Arquivada no recomeço: entra na conta do dia do parque, mas não vira alerta. */
  arquivada: boolean;
  /** AAAA-MM-DD: instalação mais a carência. Antes disso ela não é cobrada. */
  cobravelDesde: string | null;
}

export interface Anomalia {
  usinaId: string;
  dia: string;
  gerado: number;
  esperado: number;
  tipo: TipoDeAnomalia;
}

export interface UsinaSemGeracao {
  usinaId: string;
  diasComGeracao: number;
  diasNoPeriodo: number;
  de: string;
  ate: string;
}

export interface Julgamento {
  /** Todas as anomalias da janela lida, em ordem de dia. */
  anomalias: Anomalia[];
  semGeracao: UsinaSemGeracao[];
  /** Por usina, os dias julgados em que ela gerou dentro do esperado. */
  normais: Map<string, Set<string>>;
  /** Por usina, o primeiro dia da sequência boa que chega até o último dia julgado. */
  boaDesde: Map<string, string>;
  usinasComPadrao: number;
  diasAnalisados: number;
  diasDescartados: number;
  foraDoPeriodo: number;
  leiturasAbertas: number;
  historicoInsuficiente: number;
}

export function mediana(valores: number[]): number {
  if (valores.length === 0) return 0;
  const ordenado = [...valores].sort((a, b) => a - b);
  const meio = Math.floor(ordenado.length / 2);
  return ordenado.length % 2 ? ordenado[meio] : (ordenado[meio - 1] + ordenado[meio]) / 2;
}

/**
 * A leitura deste dia foi feita depois que o sol se pôs? 18h em Sergipe são 21h
 * em UTC (sem horário de verão), e às 18h já é noite o ano inteiro.
 */
export function diaFechado(dia: string, coletadaEm: Date): boolean {
  return coletadaEm.getTime() >= Date.parse(`${dia}T21:00:00Z`);
}

/** Dias inteiros entre dois dias AAAA-MM-DD. */
export function diasEntreDatas(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86_400_000);
}

/** A partir de quando a usina pode ser cobrada. */
export function cobravelDesde(instalacao: Date | null): string | null {
  if (!instalacao) return null;
  return new Date(instalacao.getTime() + CARENCIA_DIAS * 86_400_000).toISOString().slice(0, 10);
}

/** Julga cada usina em cada dia fechado, contra o esperado daquele dia. */
export function julgarGeracao(leituras: LeituraDoDia[], usinas: UsinaObservada[]): Julgamento {
  const observada = new Map(usinas.map((u) => [u.id, u]));
  const porUsina = new Map<string, Map<string, number>>();
  const diasVistos = new Set<string>();
  let foraDoPeriodo = 0;
  let leiturasAbertas = 0;

  for (const l of leituras) {
    const usina = observada.get(l.usinaId);
    if (!usina) continue;
    if (usina.cobravelDesde && l.dia < usina.cobravelDesde) {
      foraDoPeriodo++;
      continue;
    }
    if (!diaFechado(l.dia, l.coletadaEm)) {
      leiturasAbertas++;
      continue;
    }
    const dias = porUsina.get(l.usinaId) ?? new Map<string, number>();
    dias.set(l.dia, l.kwh);
    porUsina.set(l.usinaId, dias);
    diasVistos.add(l.dia);
  }

  // O padrão de cada usina é a mediana dos seus dias com geração.
  const padrao = new Map<string, number>();
  const semGeracao: UsinaSemGeracao[] = [];
  let historicoInsuficiente = 0;
  for (const [usinaId, dias] of porUsina) {
    const positivos = [...dias.values()].filter((v) => v > 0);
    if (positivos.length >= DIAS_MINIMOS) {
      padrao.set(usinaId, mediana(positivos));
    } else if (dias.size >= DIAS_MINIMOS && positivos.length <= dias.size * FRACAO_SEM_GERACAO) {
      // Observada tempo bastante e quase sem gerar. Não ter padrão é o achado:
      // tirá-la da conta como "dado ruim" esconderia justamente o pior caso.
      if (observada.get(usinaId)?.arquivada) continue;
      const ordenados = [...dias.keys()].sort();
      semGeracao.push({
        usinaId,
        diasComGeracao: positivos.length,
        diasNoPeriodo: dias.size,
        de: ordenados[0],
        ate: ordenados[ordenados.length - 1],
      });
    } else {
      historicoInsuficiente++;
    }
  }

  const anomalias: Anomalia[] = [];
  const normais = new Map<string, Set<string>>();
  /** Por usina, o resultado de cada dia julgado, em ordem: é de onde sai a sequência boa. */
  const historico = new Map<string, { dia: string; bom: boolean }[]>();
  let diasDescartados = 0;
  const diasUnicos = [...diasVistos].sort();

  for (const dia of diasUnicos) {
    const razoes: number[] = [];
    for (const [usinaId, base] of padrao) {
      const gerado = porUsina.get(usinaId)?.get(dia);
      if (gerado !== undefined && base > 0) razoes.push(gerado / base);
    }
    const fator = mediana(razoes);
    if (fator < FATOR_DIA_MINIMO) {
      diasDescartados++;
      continue;
    }
    for (const [usinaId, base] of padrao) {
      if (observada.get(usinaId)?.arquivada) continue;
      const gerado = porUsina.get(usinaId)?.get(dia);
      if (gerado === undefined) continue;
      const esperado = base * fator;
      const tipo: TipoDeAnomalia | null =
        gerado === 0 ? "offline" : gerado < esperado * LIMITE_BAIXA ? "geracao_baixa" : null;
      const dias = historico.get(usinaId) ?? [];
      dias.push({ dia, bom: tipo === null });
      historico.set(usinaId, dias);
      if (tipo) {
        anomalias.push({ usinaId, dia, gerado, esperado, tipo });
      } else {
        const bons = normais.get(usinaId) ?? new Set<string>();
        bons.add(dia);
        normais.set(usinaId, bons);
      }
    }
  }

  const boaDesde = new Map<string, string>();
  for (const [usinaId, dias] of historico) {
    let i = dias.length;
    while (i > 0 && dias[i - 1].bom) i--;
    if (dias.length - i >= DIAS_PARA_FECHAR) boaDesde.set(usinaId, dias[i].dia);
  }

  return {
    anomalias,
    semGeracao,
    normais,
    boaDesde,
    usinasComPadrao: padrao.size,
    diasAnalisados: diasUnicos.length,
    diasDescartados,
    foraDoPeriodo,
    leiturasAbertas,
    historicoInsuficiente,
  };
}

export interface AlertaDeGeracao {
  id: string;
  usinaId: string;
  tipo: string;
  /** O dia a que o alerta se refere, AAAA-MM-DD. */
  dia: string;
  /** O alerta de "praticamente sem geração", que vale para o período inteiro. */
  semGeracao: boolean;
}

/**
 * Os alertas abertos que já podem fechar, sem ninguém clicar:
 *
 * - a leitura daquele dia mudou e hoje ela está dentro do esperado, ou o alerta
 *   trocou de tipo (era zero, virou geração baixa e já tem outro no lugar);
 * - a usina voltou a gerar normalmente por `DIAS_PARA_FECHAR` dias seguidos.
 *
 * Quem chama deixa de fora o alerta que já virou OS: esse fecha com a OS.
 */
export function alertasQueFecham(alertas: AlertaDeGeracao[], j: Julgamento): string[] {
  const paradas = new Set(j.semGeracao.map((s) => s.usinaId));
  const tipoDoDia = new Map(j.anomalias.map((a) => [`${a.usinaId}|${a.dia}`, a.tipo as string]));
  return alertas
    .filter((a) => {
      const boaDesde = j.boaDesde.get(a.usinaId);
      if (a.semGeracao) return !paradas.has(a.usinaId) && boaDesde !== undefined;
      if (boaDesde !== undefined && a.dia < boaDesde) return true;
      if (j.normais.get(a.usinaId)?.has(a.dia)) return true;
      const agora = tipoDoDia.get(`${a.usinaId}|${a.dia}`);
      return agora !== undefined && agora !== a.tipo;
    })
    .map((a) => a.id);
}

export interface UsinaNoPortal {
  usinaId: string;
  contaId: string;
  arquivada: boolean;
  /** AAAA-MM-DD da leitura mais recente. Nulo: nunca mandou. */
  ultimoDia: string | null;
  /** Quando a usina foi ligada ao portal. */
  ligadaEm: Date;
}

export interface UsinaMuda {
  usinaId: string;
  /** AAAA-MM-DD da última leitura, ou de quando foi ligada ao portal. */
  desde: string;
  dias: number;
  nunca: boolean;
}

/**
 * As usinas que pararam de mandar leitura.
 *
 * Só se acusa a usina quando o portal está respondendo: se a conta não coleta há
 * um dia, ou se metade dela emudeceu junto, o problema é a coleta, e quem avisa
 * é a vigia da coleta (`sistema/vigia.ts`) — uma vez, e não uma por usina.
 */
export function usinasMudas(
  usinas: UsinaNoPortal[],
  contas: { id: string; ultimaColetaEm: Date | null }[],
  hoje: string,
  agora = new Date(),
): UsinaMuda[] {
  const mudas = new Map<string, UsinaMuda>();
  for (const conta of contas) {
    if (!conta.ultimaColetaEm || agora.getTime() - conta.ultimaColetaEm.getTime() > 86_400_000) continue;
    const daConta = usinas.filter((u) => u.contaId === conta.id);
    const semLeitura = daConta
      .map((u) => {
        const desde = u.ultimoDia ?? u.ligadaEm.toISOString().slice(0, 10);
        return { usina: u, desde, dias: diasEntreDatas(desde, hoje) };
      })
      .filter((u) => u.dias >= DIAS_SEM_LEITURA);
    if (semLeitura.length > Math.max(2, daConta.length / 2)) continue;
    for (const { usina, desde, dias } of semLeitura) {
      if (usina.arquivada) continue;
      mudas.set(usina.usinaId, { usinaId: usina.usinaId, desde, dias, nunca: usina.ultimoDia === null });
    }
  }
  return [...mudas.values()];
}

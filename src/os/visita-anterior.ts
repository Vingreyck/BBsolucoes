import { distanciaMetros } from "@/rastreamento/trilha";

import { coordenadaValida } from "./destino";

/**
 * Onde o cliente fica, aprendido na visita anterior. Vale quando a usina não tem
 * coordenada (só a coleta da Growatt traz uma) ou ainda nem existe, como na
 * instalação que vem depois da vistoria. Serve para duas coisas:
 *
 * - o app perguntar "Chegou no cliente?". Ponto errado custa uma pergunta que não
 *   aparece, ou que aparece fora de hora. Nunca uma chegada registrada errada;
 * - o botão Rota, no site e no app. Aqui o ponto errado leva a pessoa ao lugar
 *   errado, então ele precisa de prova (`valeParaRota`). Sem ela, a rota vai pelo
 *   endereço, como sempre foi.
 *
 * Sem banco — conferido pelo `testar-regras.ts`.
 */

/** O que diz se dois atendimentos são no mesmo lugar. */
export interface LugarDoAtendimento {
  clienteId: string;
  /** A usina da OS ou, sem ela, a da venda. */
  usinaId: string | null;
  projetoId: string | null;
}

/** Uma ação ou foto da OS com o ponto do GPS, como sai do banco (a coordenada vem em texto). */
export interface RegistroComPonto extends LugarDoAtendimento {
  ordemId: string;
  /** `saida` é o "Estou a caminho"; `chegada`, o "Cheguei". */
  tipo: "saida" | "chegada" | "foto";
  latitude: string | null;
  longitude: string | null;
  precisaoM: number | null;
  quando: Date;
}

export interface PontoNoMapa {
  latitude: number;
  longitude: number;
}

export interface LugarDaVisita extends PontoNoMapa {
  /**
   * O "Cheguei" e uma foto foram no mesmo lugar, e a visita foi à mesma usina ou à
   * mesma venda. A de outra venda não basta: o cliente tem um endereço só no
   * cadastro, e a venda nova pode ter trocado o dele.
   */
  valeParaRota: boolean;
}

interface Registro extends PontoNoMapa {
  tipo: RegistroComPonto["tipo"];
  quando: number;
}

/** Dois registros a até esta distância são do mesmo lugar. É o raio da chegada no app. */
const MESMO_LUGAR_M = 200;

/** Acima disso a leitura veio da antena, e não diz nem a rua. É o mesmo limite do app. */
const PRECISAO_MAXIMA_M = 100;

const juntos = (a: PontoNoMapa, b: PontoNoMapa) =>
  distanciaMetros(a.latitude, a.longitude, b.latitude, b.longitude) <= MESMO_LUGAR_M;

/**
 * 2: mesma usina ou mesma venda. 1: só o cliente é o mesmo. 0: outro lugar.
 *
 * O endereço é do cliente, então outra venda dele costuma ser na mesma casa. Já
 * duas usinas diferentes podem ser a casa e o sítio.
 */
function certeza(alvo: LugarDoAtendimento, visita: LugarDoAtendimento): 0 | 1 | 2 {
  if (alvo.clienteId !== visita.clienteId) return 0;
  if (alvo.usinaId && visita.usinaId) return alvo.usinaId === visita.usinaId ? 2 : 0;
  return alvo.projetoId && alvo.projetoId === visita.projetoId ? 2 : 1;
}

/**
 * Onde a visita aconteceu: o ponto com mais fotos e "Cheguei" em volta. As fotos
 * corrigem quem tocou em "Cheguei" na estrada ou de volta ao escritório.
 *
 * Sem foto, um "Cheguei" dado no lugar do "Estou a caminho" não diz nada: pode ter
 * sido tudo no escritório, e o app perguntaria a cada saída de lá.
 *
 * `comprovado`: o "Cheguei" e uma foto concordam. Só foto não prova, porque quem
 * esqueceu a obrigatória pode tirar uma qualquer em casa para conseguir concluir.
 */
function lugarDaVisita(registros: Registro[]): { ponto: Registro; comprovado: boolean } | null {
  const temFoto = registros.some((r) => r.tipo === "foto");
  const saidas = registros.filter((r) => r.tipo === "saida");
  // Do mais novo para o mais velho: no empate, vale o mais novo.
  const candidatos = registros
    .filter((r) => r.tipo !== "saida" && (temFoto || !saidas.some((s) => juntos(r, s))))
    .sort((a, b) => b.quando - a.quando);

  let ponto: Registro | null = null;
  let ali: Registro[] = [];
  for (const c of candidatos) {
    const perto = candidatos.filter((outro) => juntos(c, outro));
    if (perto.length <= ali.length) continue;
    ponto = c;
    ali = perto;
    // Todos no mesmo lugar, que é o comum: não há o que comparar.
    if (ali.length === candidatos.length) break;
  }
  return ponto && { ponto, comprovado: ali.some((r) => r.tipo === "chegada") && ali.some((r) => r.tipo === "foto") };
}

/**
 * O lugar da visita que melhor serve a este atendimento: a mais certa; entre iguais,
 * a comprovada; entre iguais, a mais nova.
 */
export function pontoDaVisitaAnterior(alvo: LugarDoAtendimento, registros: RegistroComPonto[]): LugarDaVisita | null {
  const visitas = new Map<string, { certeza: number; registros: Registro[] }>();
  for (const r of registros) {
    const c = certeza(alvo, r);
    if (c === 0 || r.latitude === null || r.longitude === null) continue;
    if (r.precisaoM !== null && r.precisaoM > PRECISAO_MAXIMA_M) continue;
    const ponto = { latitude: Number(r.latitude), longitude: Number(r.longitude) };
    if (!coordenadaValida(ponto.latitude, ponto.longitude)) continue;
    const visita = visitas.get(r.ordemId) ?? { certeza: c, registros: [] };
    visita.registros.push({ ...ponto, tipo: r.tipo, quando: r.quando.getTime() });
    visitas.set(r.ordemId, visita);
  }

  const [melhor] = [...visitas.values()]
    .flatMap((v) => {
      const lugar = lugarDaVisita(v.registros);
      return lugar ? [{ certeza: v.certeza, ...lugar }] : [];
    })
    .sort(
      (a, b) =>
        b.certeza - a.certeza ||
        Number(b.comprovado) - Number(a.comprovado) ||
        b.ponto.quando - a.ponto.quando,
    );
  if (!melhor) return null;
  const { latitude, longitude } = melhor.ponto;
  return { latitude, longitude, valeParaRota: melhor.comprovado && melhor.certeza === 2 };
}

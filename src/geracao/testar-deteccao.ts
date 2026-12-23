/**
 * A regra da detecção (`deteccao.ts`), sem banco. Roda dentro do
 * `npm run testar:regras`. Usinas e números inventados.
 */

import {
  alertasQueFecham,
  cobravelDesde,
  diaFechado,
  diasEntreDatas,
  julgarGeracao,
  usinasMudas,
  type LeituraDoDia,
  type UsinaObservada,
} from "./deteccao";

type Confere = (condicao: boolean, o_que: string) => void;

const dia = (n: number) => `2026-12-${String(n).padStart(2, "0")}`;
const usina = (id: string, extra: Partial<UsinaObservada> = {}): UsinaObservada => ({ id, arquivada: false, cobravelDesde: null, ...extra });

/** Uma leitura por dia a partir do dia 1, colhida às 19h daquele dia (22h UTC). */
function serie(usinaId: string, valores: (number | null)[], hora = 22): LeituraDoDia[] {
  return valores.flatMap((kwh, i) =>
    kwh === null ? [] : [{ usinaId, dia: dia(i + 1), kwh, coletadaEm: new Date(`${dia(i + 1)}T${String(hora).padStart(2, "0")}:00:00Z`) }],
  );
}

export function testarDeteccao(confere: Confere): void {
  const igual = (obtido: unknown, esperado: unknown, o_que: string) =>
    confere(JSON.stringify(obtido) === JSON.stringify(esperado), `${o_que} — esperava ${JSON.stringify(esperado)}, veio ${JSON.stringify(obtido)}`);

  // ------------------------------------------------------------ o dia fechado
  confere(!diaFechado("2026-12-10", new Date("2026-12-10T20:59:00Z")), "leitura das 17h59 não fecha o dia");
  confere(diaFechado("2026-12-10", new Date("2026-12-10T21:00:00Z")), "leitura das 18h fecha o dia");
  confere(diaFechado("2026-12-10", new Date("2026-12-11T09:00:00Z")), "relida na manhã seguinte, está fechada");
  igual(diasEntreDatas("2026-11-29", "2026-12-02"), 3, "dias entre datas passa pela virada do mês");
  igual(cobravelDesde(new Date("2026-12-01T00:00:00Z")), "2026-12-06", "cinco dias de carência depois da instalação");
  igual(cobravelDesde(null), null, "sem data de instalação, cobra desde sempre");

  // ------------------------------------------------------------ parada e fraca
  const normal = (n: number) => Array.from({ length: n }, () => 20);
  const vizinhas = ["v1", "v2", "v3", "v4"];
  const parque = vizinhas.flatMap((v) => serie(v, normal(12)));
  const usinas = [...vizinhas.map((v) => usina(v)), usina("alvo")];

  let j = julgarGeracao([...parque, ...serie("alvo", [...normal(10), 0, 3])], usinas);
  igual(
    j.anomalias.map((a) => [a.usinaId, a.dia, a.tipo]),
    [["alvo", dia(11), "offline"], ["alvo", dia(12), "geracao_baixa"]],
    "zerou é offline, 15% do esperado é geração baixa",
  );
  confere(j.boaDesde.get("v1") === dia(1), "a vizinha está boa desde o começo");
  confere(!j.boaDesde.has("alvo"), "quem terminou mal não tem sequência boa");

  // O caso que dava alarme falso: às 10h, a usina lida às 6h ainda tem zero.
  const deManha = [...parque, ...serie("alvo", normal(12))].map((l) =>
    l.dia === dia(12) ? { ...l, kwh: l.usinaId === "alvo" ? 0 : 8, coletadaEm: new Date(`${dia(12)}T13:00:00Z`) } : l,
  );
  j = julgarGeracao(deManha, usinas);
  igual(j.anomalias, [], "o dia pela metade não acusa ninguém");
  igual(j.leiturasAbertas, 5, "as cinco leituras do dia aberto ficam para depois");

  // Dia de chuva: todo mundo cai junto, ninguém é acusado.
  const chuva = [...vizinhas, "alvo"].flatMap((v) => serie(v, [...normal(11), 2]));
  j = julgarGeracao(chuva, usinas);
  igual([j.anomalias.length, j.diasDescartados], [0, 1], "dia ruim para todos é descartado");

  // ------------------------------------------------------------ sem geração
  j = julgarGeracao([...parque, ...serie("alvo", Array.from({ length: 12 }, () => 0))], usinas);
  igual(j.semGeracao.map((s) => [s.usinaId, s.diasComGeracao, s.diasNoPeriodo, s.de, s.ate]), [["alvo", 0, 12, dia(1), dia(12)]], "doze dias zerados é sem geração");
  j = julgarGeracao([...parque, ...serie("alvo", [0, 20, 20, 20, 20, 20, 20])], usinas);
  igual([j.semGeracao.length, j.historicoInsuficiente], [0, 1], "usina nova com um dia ruim em sete não é 'sem geração'");
  j = julgarGeracao([...parque, ...serie("alvo", Array.from({ length: 12 }, () => 0))], [...vizinhas.map((v) => usina(v)), usina("alvo", { arquivada: true })]);
  igual(j.semGeracao, [], "arquivada não vira 'sem geração'");
  j = julgarGeracao([...parque, ...serie("alvo", [...normal(11), 0])], [...vizinhas.map((v) => usina(v)), usina("alvo", { arquivada: true })]);
  igual(j.anomalias, [], "arquivada não vira alerta de dia parado");
  j = julgarGeracao([...parque, ...serie("alvo", [0, 0, ...normal(10)])], [...vizinhas.map((v) => usina(v)), usina("alvo", { cobravelDesde: dia(3) })]);
  igual([j.anomalias.length, j.foraDoPeriodo], [0, 2], "antes da carência não se cobra geração");

  // ------------------------------------------------------------ o alerta que se fecha
  const alerta = (id: string, d: number, tipo = "offline", semGeracao = false) => ({ id, usinaId: "alvo", tipo, dia: dia(d), semGeracao });
  j = julgarGeracao([...parque, ...serie("alvo", [...normal(7), 0, 0, 20, 20, 20])], usinas);
  igual(j.boaDesde.get("alvo"), dia(10), "voltou a gerar no dia 10");
  igual(alertasQueFecham([alerta("a", 8), alerta("b", 9), alerta("s", 9, "offline", true)], j), ["a", "b", "s"], "três dias bons fecham os alertas antigos");
  j = julgarGeracao([...parque, ...serie("alvo", [...normal(8), 0, 0, 20, 20])], usinas);
  igual(alertasQueFecham([alerta("a", 9)], j), [], "dois dias bons ainda não fecham");
  j = julgarGeracao([...parque, ...serie("alvo", [...normal(10), 20, 0])], usinas);
  igual(alertasQueFecham([alerta("corrigida", 11), alerta("parada", 12)], j), ["corrigida"], "leitura corrigida fecha só o alerta daquele dia");
  j = julgarGeracao([...parque, ...serie("alvo", [...normal(11), 4])], usinas);
  igual(alertasQueFecham([alerta("era-zero", 12), alerta("fraca", 12, "geracao_baixa")], j), ["era-zero"], "o que era zero e virou fraca troca de alerta");
  j = julgarGeracao([...parque, ...serie("alvo", Array.from({ length: 12 }, () => 0))], usinas);
  igual(alertasQueFecham([alerta("s", 5, "offline", true)], j), [], "continua sem gerar: o alerta fica");

  // ------------------------------------------------------------ a usina muda
  const agora = new Date("2026-12-23T18:00:00Z");
  const conta = { id: "c1", ultimaColetaEm: new Date("2026-12-23T17:00:00Z") };
  const noPortal = (usinaId: string, ultimoDia: string | null, extra = {}) => ({
    usinaId,
    contaId: "c1",
    arquivada: false,
    ultimoDia,
    ligadaEm: new Date("2026-12-01T12:00:00Z"),
    ...extra,
  });
  const vivas = ["a", "b", "c", "d"].map((u) => noPortal(u, "2026-12-23"));
  igual(
    usinasMudas([...vivas, noPortal("muda", "2026-12-20"), noPortal("ontem", "2026-12-21")], [conta], "2026-12-23", agora),
    [{ usinaId: "muda", desde: "2026-12-20", dias: 3, nunca: false }],
    "três dias sem leitura é usina muda; dois ainda não",
  );
  igual(
    usinasMudas([...vivas, noPortal("nova", null, { ligadaEm: new Date("2026-12-22T12:00:00Z") }), noPortal("nunca", null)], [conta], "2026-12-23", agora).map((m) => [m.usinaId, m.nunca]),
    [["nunca", true]],
    "ligada há semanas e nunca leu, avisa; ligada ontem, espera",
  );
  igual(usinasMudas([...vivas, noPortal("velha", "2026-12-01", { arquivada: true })], [conta], "2026-12-23", agora), [], "arquivada muda não avisa");
  igual(
    usinasMudas(["a", "b", "c", "d"].map((u) => noPortal(u, "2026-12-10")), [conta], "2026-12-23", agora),
    [],
    "a conta inteira muda é o portal, não as usinas",
  );
  igual(
    usinasMudas([...vivas, noPortal("muda", "2026-12-10")], [{ id: "c1", ultimaColetaEm: new Date("2026-12-21T17:00:00Z") }], "2026-12-23", agora),
    [],
    "sem coleta há mais de um dia, não se acusa usina",
  );
}

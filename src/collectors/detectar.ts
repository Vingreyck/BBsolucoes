import "dotenv/config";

import { and, asc, eq, gte, inArray, isNull, like, ne, or, sql } from "drizzle-orm";

import { dataBr } from "../datas";
import { db, schema } from "../db";
import {
  alertasQueFecham,
  CARENCIA_DIAS,
  cobravelDesde,
  DIAS_MINIMOS,
  julgarGeracao,
  usinasMudas,
  type Anomalia,
  type LeituraDoDia,
} from "../geracao/deteccao";
import { hojeEmSergipe } from "../geracao/parque";
import { ehSemGeracao } from "../os/usina-parada";

/**
 * Detecta usina parada, usina rendendo abaixo do normal e usina que parou de
 * mandar leitura, a partir da série diária de geração — e fecha sozinho o alerta
 * cujo problema passou.
 *
 * Por que não usar o Fault Log da Growatt: ele registrou **um** evento em cinco
 * meses, enquanto o painel mostrava cinco usinas offline no mesmo instante. Ele
 * só enxerga falha que o inversor consegue reportar — se o datalogger cai,
 * ninguém reporta nada. A geração é o sinal honesto: usina que não gerou, parou.
 *
 * A regra inteira mora em `geracao/deteccao.ts`, sem banco e com teste. Aqui só
 * se lê, grava e conta o que aconteceu.
 *
 *   npm run detectar
 *   npm run detectar -- --dias 60   (julga os últimos 60 dias; o normal são 15)
 *   npm run detectar -- --reset     (apaga os alertas da regra antes)
 *   npm run detectar -- --empresa <id>   (só essa empresa)
 */

/** Quanto do histórico entra na conta do padrão de cada usina. */
const JANELA_DIAS = 90;

/**
 * De quantos dias para cá se abre alerta. O que é mais velho já foi julgado nas
 * rodadas anteriores: rejulgar a série toda, de hora em hora, era trabalho que
 * só crescia e ainda abria alerta de dois meses atrás quando o padrão mudava um
 * pouco.
 */
const JULGAR_DIAS = 15;

const LOTE = 500;

function diasAtras(dia: string, n: number): string {
  const d = new Date(`${dia}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

/** O dia do alerta: a regra grava sempre ao meio-dia UTC daquele dia. */
const meioDia = (dia: string) => new Date(`${dia}T12:00:00Z`);

/**
 * `--reset` apaga os alertas gerados por regra antes de detectar de novo.
 *
 * Uma vez resolvido, o alerta não volta — que é o certo em operação, mas
 * atrapalha na hora de mostrar a tela para alguém. Apaga só o que a regra criou
 * e que ninguém pegou para fazer: alerta de portal tem código de fabricante e
 * não dá para regenerar pela série; alerta que já virou ordem de serviço
 * representa trabalho de verdade.
 */
async function apagarAlertasDaRegra(empresaId: string): Promise<void> {
  const apagados = await db
    .delete(schema.alerta)
    .where(
      and(
        eq(schema.alerta.empresaId, empresaId),
        isNull(schema.alerta.codigoFabricante),
        isNull(schema.alerta.ordemServicoId),
      ),
    )
    .returning({ id: schema.alerta.id });
  console.log(`--reset: ${apagados.length} alertas de regra apagados. Os que viraram OS ficaram.\n`);
}

/**
 * A geração do dia por usina: a soma dos inversores quando o portal entrega por
 * equipamento, senão a leitura da usina. Antes cada linha sobrescrevia a
 * anterior, e a usina com dois inversores era julgada só pelo último — um deles
 * zerado podia virar "não gerou nada" e abrir OS com a usina gerando.
 */
async function lerSerie(empresaId: string, desde: string): Promise<LeituraDoDia[]> {
  const l = schema.leitura;
  const linhas = await db
    .select({
      usinaId: l.usinaId,
      dia: sql<string>`(${l.medidoEm} at time zone 'UTC')::date::text`,
      kwh: sql<number | null>`coalesce(
        sum(${l.energiaKwh}) filter (where ${l.equipamentoId} is not null),
        max(${l.energiaKwh}) filter (where ${l.equipamentoId} is null)
      )::float8`,
      // Com vários inversores, o dia só está fechado quando o último foi lido.
      coletadaEm: sql<string>`coalesce(
        min(${l.coletadoEm}) filter (where ${l.equipamentoId} is not null),
        max(${l.coletadoEm}) filter (where ${l.equipamentoId} is null)
      )`,
    })
    .from(l)
    .where(and(eq(l.empresaId, empresaId), eq(l.granularidade, "dia"), gte(l.medidoEm, new Date(`${desde}T00:00:00Z`))))
    .groupBy(l.usinaId, sql`(${l.medidoEm} at time zone 'UTC')::date`);
  return linhas
    .filter((r): r is typeof r & { kwh: number } => r.kwh !== null)
    .map((r) => ({ usinaId: r.usinaId, dia: r.dia, kwh: r.kwh, coletadaEm: new Date(r.coletadaEm) }));
}

async function resolver(ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += LOTE) {
    await db
      .update(schema.alerta)
      .set({ status: "resolvido", resolvidoEm: new Date() })
      .where(inArray(schema.alerta.id, ids.slice(i, i + LOTE)));
  }
}

async function gravar(novos: (typeof schema.alerta.$inferInsert)[]): Promise<number> {
  let gravados = 0;
  for (let i = 0; i < novos.length; i += LOTE) {
    const r = await db
      .insert(schema.alerta)
      .values(novos.slice(i, i + LOTE))
      .onConflictDoNothing()
      .returning({ id: schema.alerta.id });
    gravados += r.length;
  }
  return gravados;
}

function mensagemDaAnomalia(a: Anomalia): string {
  return a.tipo === "offline"
    ? `Não gerou nada em ${dataBr(a.dia)}, quando o esperado era ${a.esperado.toFixed(1)} kWh`
    : `Gerou ${a.gerado.toFixed(1)} kWh em ${dataBr(a.dia)}, ${Math.round(
        (1 - a.gerado / a.esperado) * 100,
      )}% abaixo dos ${a.esperado.toFixed(1)} kWh esperados`;
}

async function detectarNaEmpresa(empresaId: string, julgarDias: number): Promise<void> {
  const hoje = hojeEmSergipe();
  const usinas = await db.query.usina.findMany({
    where: eq(schema.usina.empresaId, empresaId),
    columns: { id: true, nome: true, arquivadaEm: true, dataInstalacao: true },
  });
  if (!usinas.length) {
    console.log("Nenhuma usina cadastrada.");
    return;
  }
  const nomeDaUsina = new Map(usinas.map((u) => [u.id, u.nome]));

  const leituras = await lerSerie(empresaId, diasAtras(hoje, Math.max(JANELA_DIAS, julgarDias)));
  if (!leituras.length) {
    console.log("Não há série diária dos últimos meses no banco: nada a julgar pela geração.");
  }
  const j = julgarGeracao(
    leituras,
    usinas.map((u) => ({
      id: u.id,
      arquivada: u.arquivadaEm !== null,
      cobravelDesde: cobravelDesde(u.dataInstalacao),
    })),
  );

  console.log(
    `${j.usinasComPadrao} usinas com padrão estabelecido, ${j.diasAnalisados} dias analisados` +
      (j.diasDescartados ? `, ${j.diasDescartados} descartados por tempo ruim` : "") +
      ".",
  );
  if (j.leiturasAbertas) {
    console.log(`${j.leiturasAbertas} leituras de dia que ainda não fechou: ficam para depois do pôr do sol.`);
  }
  if (j.foraDoPeriodo) {
    console.log(`${j.foraDoPeriodo} leituras anteriores à instalação (mais ${CARENCIA_DIAS} dias de carência), ignoradas.`);
  }
  if (j.historicoInsuficiente) {
    console.log(`${j.historicoInsuficiente} usinas com menos de ${DIAS_MINIMOS} dias bons para comparar — nada afirmado sobre elas.`);
  }

  // O que está aberto hoje e nasceu da regra (o alerta de portal tem código).
  const abertos = await db.query.alerta.findMany({
    where: and(
      eq(schema.alerta.empresaId, empresaId),
      isNull(schema.alerta.codigoFabricante),
      ne(schema.alerta.status, "resolvido"),
    ),
    columns: { id: true, usinaId: true, tipo: true, abertoEm: true, mensagem: true, ordemServicoId: true },
    orderBy: asc(schema.alerta.abertoEm),
  });

  const fechar = new Set(
    alertasQueFecham(
      abertos
        .filter((a) => !a.ordemServicoId && (a.tipo === "offline" || a.tipo === "geracao_baixa"))
        .map((a) => ({
          id: a.id,
          usinaId: a.usinaId,
          tipo: a.tipo,
          dia: a.abertoEm.toISOString().slice(0, 10),
          semGeracao: ehSemGeracao(a.mensagem),
        })),
      j,
    ),
  );
  const novos: (typeof schema.alerta.$inferInsert)[] = [];

  // ------------------------------------------------ praticamente sem geração
  // Condição contínua, não um evento por dia: um alerta por usina, atualizado.
  for (const s of [...j.semGeracao].sort((a, b) => a.diasComGeracao - b.diasComGeracao)) {
    const rotulo =
      s.diasComGeracao === 0
        ? `não gerou em nenhum dos ${s.diasNoPeriodo} dias`
        : `gerou em apenas ${s.diasComGeracao} de ${s.diasNoPeriodo} dias`;
    const mensagem = `Praticamente sem geração: ${rotulo} entre ${dataBr(s.de)} e ${dataBr(s.ate)}`;
    console.log(`  ${nomeDaUsina.get(s.usinaId) ?? s.usinaId}: ${rotulo}`);

    const jaTem = abertos.filter((a) => a.usinaId === s.usinaId && a.tipo === "offline" && ehSemGeracao(a.mensagem));
    const principal = jaTem.find((a) => a.ordemServicoId) ?? jaTem[0];
    if (!principal) {
      novos.push({
        empresaId,
        usinaId: s.usinaId,
        tipo: "offline",
        severidade: "critico",
        mensagem,
        abertoEm: meioDia(s.ate),
      });
      continue;
    }
    if (!principal.ordemServicoId && principal.mensagem !== mensagem) {
      await db.update(schema.alerta).set({ mensagem }).where(eq(schema.alerta.id, principal.id));
    }
    // As repetições que a versão antiga abria todo dia.
    for (const a of jaTem) if (a.id !== principal.id && !a.ordemServicoId) fechar.add(a.id);
  }

  // ------------------------------------------------ dia parado ou fraco
  const desde = diasAtras(hoje, julgarDias);
  const recentes = j.anomalias.filter((a) => a.dia >= desde);
  // Quem já voltou a gerar bem não ganha alerta de dia que passou.
  const pedemAlerta = recentes.filter((a) => {
    const boa = j.boaDesde.get(a.usinaId);
    return boa === undefined || a.dia >= boa;
  });
  for (const a of pedemAlerta) {
    novos.push({
      empresaId,
      usinaId: a.usinaId,
      tipo: a.tipo,
      severidade: a.tipo === "offline" ? "critico" : "atencao",
      mensagem: mensagemDaAnomalia(a),
      abertoEm: meioDia(a.dia),
    });
  }

  // ------------------------------------------------ usina que emudeceu
  const [vinculos, contas] = await Promise.all([
    db
      .select({
        usinaId: schema.vinculoPortal.usinaId,
        contaId: schema.vinculoPortal.contaPortalId,
        ligadaEm: schema.vinculoPortal.criadoEm,
        arquivadaEm: schema.usina.arquivadaEm,
        ultimoDia: sql<string | null>`(
          select (max(l.medido_em) at time zone 'UTC')::date::text from leitura l
          where l.usina_id = ${schema.vinculoPortal.usinaId} and l.granularidade = 'dia'
        )`,
      })
      .from(schema.vinculoPortal)
      .innerJoin(schema.usina, eq(schema.usina.id, schema.vinculoPortal.usinaId))
      .where(eq(schema.vinculoPortal.empresaId, empresaId)),
    db.query.contaPortal.findMany({
      where: eq(schema.contaPortal.empresaId, empresaId),
      columns: { id: true, ultimaColetaEm: true },
    }),
  ]);
  const mudas = usinasMudas(
    vinculos.map((v) => ({ ...v, arquivada: v.arquivadaEm !== null })),
    contas,
    hoje,
  );
  const mudaDesde = new Map(mudas.map((m) => [m.usinaId, m.desde]));
  for (const m of mudas) {
    novos.push({
      empresaId,
      usinaId: m.usinaId,
      tipo: "sem_comunicacao",
      severidade: "atencao",
      mensagem: m.nunca
        ? `Ligada ao portal em ${dataBr(m.desde)} e nunca mandou leitura. Confira o cadastro e a internet do datalogger.`
        : `Sem leitura desde ${dataBr(m.desde)}. O portal não recebe os dados desta usina: confira a internet do datalogger (Wi-Fi do cliente).`,
      abertoEm: meioDia(m.desde),
    });
  }
  const ultimoDiaDe = new Map(vinculos.map((v) => [v.usinaId, v.ultimoDia]));
  for (const a of abertos) {
    if (a.tipo !== "sem_comunicacao" || a.ordemServicoId || mudaDesde.has(a.usinaId)) continue;
    // Voltou a mandar leitura depois do dia em que emudeceu.
    const ultimo = ultimoDiaDe.get(a.usinaId);
    if (ultimo && ultimo > a.abertoEm.toISOString().slice(0, 10)) fechar.add(a.id);
  }

  // ------------------------------------------------ aviso por inversor da Growatt
  // O portal diz que o inversor caiu e não avisa quando volta: sem isto o aviso
  // ficava aberto para sempre. Quem fecha é a geração, depois de dias normais —
  // com um de dois inversores parado a usina rende metade, e o aviso continua.
  const daGrowatt = await db.query.alerta.findMany({
    where: and(
      eq(schema.alerta.empresaId, empresaId),
      or(like(schema.alerta.codigoFabricante, "growatt-lost-%"), eq(schema.alerta.codigoFabricante, "growatt-offline")),
      ne(schema.alerta.status, "resolvido"),
      isNull(schema.alerta.ordemServicoId),
    ),
    columns: { id: true, usinaId: true, abertoEm: true },
  });
  for (const a of daGrowatt) {
    const boa = j.boaDesde.get(a.usinaId);
    if (boa !== undefined && a.abertoEm.toISOString().slice(0, 10) < boa) fechar.add(a.id);
  }

  const gravados = await gravar(novos);
  await resolver([...fechar]);

  // ------------------------------------------------ resumo da rodada
  const porUsina = new Map<string, Anomalia[]>();
  for (const a of pedemAlerta) porUsina.set(a.usinaId, [...(porUsina.get(a.usinaId) ?? []), a]);
  if (porUsina.size) console.log(`\n${pedemAlerta.length} dias com anomalia em ${porUsina.size} usinas:`);
  for (const [usinaId, lista] of [...porUsina].sort((a, b) => b[1].length - a[1].length)) {
    const parados = lista.filter((a) => a.tipo === "offline");
    const fracos = lista.length - parados.length;
    const partes = [parados.length ? `${parados.length} dias parada` : "", fracos ? `${fracos} dias fraca` : ""].filter(Boolean);
    const perdido = lista.reduce((s, a) => s + (a.esperado - a.gerado), 0);
    console.log(`  ${nomeDaUsina.get(usinaId) ?? usinaId}: ${partes.join(", ")} · ${perdido.toFixed(0)} kWh deixados de gerar`);
  }
  if (mudas.length) {
    console.log(`\n${mudas.length} usinas sem mandar leitura:`);
    for (const m of mudas) console.log(`  ${nomeDaUsina.get(m.usinaId) ?? m.usinaId}: há ${m.dias} dias`);
  }
  console.log(`\n${gravados} alertas novos gravados, ${fechar.size} fechados porque o problema passou.`);
}

async function main() {
  const arg = process.argv.indexOf("--dias");
  const julgarDias = arg >= 0 ? Math.max(1, Number(process.argv[arg + 1]) || JULGAR_DIAS) : JULGAR_DIAS;

  const so = process.argv.indexOf("--empresa");
  const empresas = await db.query.empresa.findMany({
    where: so >= 0 ? eq(schema.empresa.id, process.argv[so + 1] ?? "") : undefined,
    columns: { id: true, nome: true },
    orderBy: asc(schema.empresa.criadoEm),
  });
  if (!empresas.length) {
    console.error("Nenhuma empresa no banco. Rode `npm run db:seed` primeiro.");
    process.exit(1);
  }
  for (const empresa of empresas) {
    if (empresas.length > 1) console.log(`\n${empresa.nome}`);
    if (process.argv.includes("--reset")) await apagarAlertasDaRegra(empresa.id);
    await detectarNaEmpresa(empresa.id, julgarDias);
  }
  process.exit(0);
}

main().catch((erro) => {
  console.error("Falhou:", erro instanceof Error ? erro.message : erro);
  process.exit(1);
});

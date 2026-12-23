import "dotenv/config";

import { spawnSync } from "node:child_process";

import { and, eq, inArray, ne } from "drizzle-orm";

import { GET } from "@/app/api/saude/route";
import { db, schema } from "@/db";
import { empresaPrincipal } from "@/db/empresa-principal";
import { geracaoDoParque, hojeEmSergipe } from "@/geracao/parque";

import { abrirAlertaDoPortal, fecharAlertasDoPortal, recusarListaVazia } from "./alertas-do-portal";

/**
 * A detecção e os alertas dos portais contra o banco de verdade:
 *
 *   npm run testar:coleta
 *
 * Cria duas empresas só dele, com usinas que param, voltam, emudecem ou são
 * arquivadas, roda o detector de verdade duas vezes e confere o que abriu e o que
 * fechou. Apaga tudo no fim.
 */

let falhas = 0;
let total = 0;
function igual(obtido: unknown, esperado: unknown, descricao: string) {
  total++;
  const ok = JSON.stringify(obtido) === JSON.stringify(esperado);
  if (!ok) falhas++;
  console.log(ok ? `  ok  ${descricao}` : `  FALHOU  ${descricao}: esperava ${JSON.stringify(esperado)}, veio ${JSON.stringify(obtido)}`);
}

const DIA = 86_400_000;
const hoje = hojeEmSergipe();
/** AAAA-MM-DD de `n` dias atrás. */
const dia = (n: number) => new Date(Date.parse(`${hoje}T00:00:00Z`) - n * DIA).toISOString().slice(0, 10);
const meioDia = (d: string) => new Date(`${d}T12:00:00Z`);
/** 20h daquele dia em Sergipe: a leitura do dia já fechado. */
const aNoite = (d: string) => new Date(Date.parse(`${d}T23:00:00Z`));

async function main() {
  const marca = `teste-coleta-${Date.now()}`;
  const [outra, empresa] = await db
    .insert(schema.empresa)
    .values([
      { nome: `Sem portal ${marca} (pode apagar)`, criadoEm: new Date("2020-01-01T00:00:00Z") },
      { nome: `Empresa ${marca} (pode apagar)`, criadoEm: new Date("2021-01-01T00:00:00Z") },
    ])
    .returning({ id: schema.empresa.id });
  const ids = [outra.id, empresa.id];

  try {
    const nomes = ["normal1", "normal2", "normal3", "normal4", "normal5", "parou", "doisInversores", "emudeceu", "nuncaGerou", "arquivada", "voltou", "nuncaMandou", "comOs"] as const;
    type Nome = (typeof nomes)[number];
    const criadas = await db
      .insert(schema.usina)
      .values(nomes.map((nome) => ({ empresaId: empresa.id, nome, potenciaKwp: "5", arquivadaEm: nome === "arquivada" ? new Date() : null })))
      .returning({ id: schema.usina.id, nome: schema.usina.nome });
    const usina = Object.fromEntries(criadas.map((u) => [u.nome, u.id])) as Record<Nome, string>;
    const nomeDe = new Map(criadas.map((u) => [u.id, u.nome]));

    const [conta, parada] = await db
      .insert(schema.contaPortal)
      .values([
        { empresaId: empresa.id, fabricante: "growatt", apelido: marca, ultimaColetaEm: new Date() },
        // Só tem a usina arquivada: não pode contar como coleta atrasada.
        { empresaId: empresa.id, fabricante: "solis", apelido: marca, ultimaColetaEm: new Date(Date.now() - 9 * DIA) },
      ])
      .returning({ id: schema.contaPortal.id });
    await db.insert(schema.vinculoPortal).values(
      nomes.map((nome, i) => ({
        empresaId: empresa.id, usinaId: usina[nome], contaPortalId: nome === "arquivada" ? parada.id : conta.id, idExterno: `${marca}-${i}`, criadoEm: new Date(Date.now() - 40 * DIA),
      })),
    );

    // Trinta dias de geração. O dia 7 atrás choveu para todo mundo.
    const [inv1, inv2] = await db
      .insert(schema.equipamento)
      .values([1, 2].map((n) => ({ empresaId: empresa.id, usinaId: usina.doisInversores, tipo: "inversor" as const, numeroSerie: `${marca}-inv${n}` })))
      .returning({ id: schema.equipamento.id });
    const leituras: (typeof schema.leitura.$inferInsert)[] = [];
    const ler = (nome: Nome, d: number, kwh: number, equipamentoId: string | null = null, coletadoEm = aNoite(dia(d))) =>
      leituras.push({ empresaId: empresa.id, usinaId: usina[nome], equipamentoId, medidoEm: meioDia(dia(d)), granularidade: "dia", energiaKwh: String(kwh), coletadoEm });
    for (let d = 30; d >= 1; d--) {
      const sol = d === 7 ? 0.1 : 1;
      for (const n of ["normal1", "normal2", "normal3", "normal4", "normal5", "arquivada"] as const) ler(n, d, 20 * sol);
      ler("parou", d, d <= 2 ? 0 : 20 * sol);
      ler("comOs", d, d <= 2 ? 0 : 20 * sol);
      ler("voltou", d, d >= 10 && d <= 12 ? 0 : 20 * sol);
      ler("nuncaGerou", d, 0);
      if (d > 5) ler("emudeceu", d, 20 * sol);
      // Um inversor zerou nos últimos dois dias, o outro seguiu gerando.
      ler("doisInversores", d, d <= 2 ? 0 : 10 * sol, inv1.id);
      ler("doisInversores", d, 10 * sol, inv2.id);
    }
    // Hoje, lido de manhã: ainda não terminou, e o zero não prova nada.
    ler("normal1", 0, 0, null, new Date(`${hoje}T10:00:00Z`));
    await db.insert(schema.leitura).values(leituras);

    // Alertas de antes: a que voltou a gerar, e uma parada que já virou OS.
    const [cliente] = await db.insert(schema.cliente).values({ empresaId: empresa.id, tipo: "pf", nome: "Cliente teste" }).returning({ id: schema.cliente.id });
    const [os] = await db
      .insert(schema.ordemServico)
      .values({ empresaId: empresa.id, numero: 1, clienteId: cliente.id, usinaId: usina.comOs, tipo: "corretiva", descricao: "Teste" })
      .returning({ id: schema.ordemServico.id });
    const alerta = (nome: Nome, d: number, extra: Partial<typeof schema.alerta.$inferInsert> = {}) => ({
      empresaId: empresa.id, usinaId: usina[nome], tipo: "offline" as const, severidade: "critico" as const, mensagem: "Não gerou nada", abertoEm: meioDia(dia(d)), ...extra,
    });
    await db.insert(schema.alerta).values([
      alerta("voltou", 12),
      alerta("voltou", 12, { tipo: "alarme_inversor", codigoFabricante: "growatt-lost-abc", mensagem: "Inversor sem comunicação" }),
      alerta("comOs", 2, { ordemServicoId: os.id }),
    ]);

    const abertos = async () => {
      const linhas = await db.query.alerta.findMany({
        where: and(eq(schema.alerta.empresaId, empresa.id), ne(schema.alerta.status, "resolvido")),
        columns: { usinaId: true, tipo: true, mensagem: true, abertoEm: true },
      });
      return linhas.map((l) => `${nomeDe.get(l.usinaId)}|${l.tipo}|${l.abertoEm.toISOString().slice(0, 10)}`).sort();
    };
    const detectar = () => {
      const r = spawnSync(process.execPath, ["--import", "tsx", "src/collectors/detectar.ts", "--empresa", empresa.id], { encoding: "utf8" });
      if (r.status !== 0) console.log(r.stdout, r.stderr);
      return r;
    };

    console.log("\nDetector");
    const primeira = detectar();
    igual(primeira.status, 0, "roda até o fim");
    const esperados = [
      `comOs|offline|${dia(1)}`,
      `comOs|offline|${dia(2)}`,
      `emudeceu|sem_comunicacao|${dia(6)}`,
      `nuncaGerou|offline|${dia(1)}`,
      `nuncaMandou|sem_comunicacao|${dia(40)}`,
      `parou|offline|${dia(1)}`,
      `parou|offline|${dia(2)}`,
    ].sort();
    igual(await abertos(), esperados, "abre o que parou, o que nunca gerou e o que emudeceu; fecha o que voltou");
    const contagem = (saida: string) => /(\d+) alertas novos gravados, (\d+) fechados/.exec(saida)?.slice(1);
    igual(contagem(primeira.stdout), ["6", "2"], "seis novos (a parada com OS não repete o dia dela) e dois fechados");
    igual(contagem(detectar().stdout), ["0", "0"], "a rodada seguinte não repete nem fecha nada");
    igual(await abertos(), esperados, "e o quadro continua o mesmo");

    // A que parou volta a gerar: três dias bons fecham os alertas dela sozinhos.
    await db
      .update(schema.leitura)
      .set({ energiaKwh: "20" })
      .where(and(eq(schema.leitura.usinaId, usina.parou), inArray(schema.leitura.medidoEm, [1, 2].map((d) => meioDia(dia(d))))));
    detectar();
    igual((await abertos()).filter((a) => a.startsWith("parou")), [], "voltou a gerar: o alerta se fecha");

    console.log("\nNúmeros do Início");
    const parque = await geracaoDoParque(empresa.id);
    igual(parque.usinas, 12, "a arquivada fica de fora");
    igual((parque.ultimaColeta?.getTime() ?? 0) > Date.now() - DIA, true, "a conta que só tem usina arquivada não conta como atrasada");
    igual(parque.dias.length, 30, "trinta dias");

    console.log("\nSaúde");
    await db.update(schema.contaPortal).set({ ultimaColetaEm: new Date(Date.now() - 3 * DIA) }).where(eq(schema.contaPortal.id, conta.id));
    const saude = (await (await GET()).json()) as { verificacoes: { nome: string; ok: boolean; detalhe: string }[] };
    const portais = saude.verificacoes.find((v) => v.nome.includes("portais"));
    igual([portais?.ok, portais?.detalhe.includes("growatt")], [false, true], `a conta parada aparece na saúde (${portais?.detalhe})`);
    igual(portais?.detalhe.includes("solis"), false, "a que só tem usina arquivada, não");

    console.log("\nAlerta que vem do portal");
    const doPortal = { empresaId: empresa.id, usinaId: usina.normal1, tipo: "alarme_inversor" as const, severidade: "atencao" as const, codigo: "huawei-falha", umPorUsina: true };
    igual(
      [await abrirAlertaDoPortal({ ...doPortal, mensagem: "3 alarmes" }), await abrirAlertaDoPortal({ ...doPortal, mensagem: "4 alarmes" })],
      [true, false],
      "o mesmo problema em duas rodadas: um alerta só",
    );
    const lido = await db.query.alerta.findFirst({ where: and(eq(schema.alerta.usinaId, usina.normal1), eq(schema.alerta.codigoFabricante, "huawei-falha")) });
    igual(lido?.mensagem, "4 alarmes", "com o texto de agora");
    igual(await fecharAlertasDoPortal(empresa.id, "huawei-", [usina.normal2]), 0, "o portal diz que outra usina está bem: não mexe nesta");
    igual(await fecharAlertasDoPortal(empresa.id, "huawei-", [usina.normal1]), 1, "o portal diz que passou: fecha");
    igual(await abrirAlertaDoPortal({ ...doPortal, mensagem: "4 alarmes" }), false, "fechado há pouco não reabre na hora");

    igual(await recusarListaVazia(conta.id, 0, "Growatt").then(() => "passou", (e: Error) => e.message.includes("sem nenhuma usina")), true, "lista vazia com usina ligada é erro");
    igual(await recusarListaVazia(parada.id, 0, "Solis").then(() => "passou"), "passou", "lista vazia numa conta só com arquivada, não");

    console.log("\nDe quem são as credenciais");
    const comConta = await db.selectDistinct({ id: schema.contaPortal.empresaId }).from(schema.contaPortal);
    if (comConta.length === 1) {
      igual((await empresaPrincipal("growatt"))?.id, empresa.id, "a que tem conta do portal, e não a mais antiga");
      igual((await empresaPrincipal("hoymiles"))?.id, empresa.id, "sem conta deste portal, a que tem algum");
    } else {
      // Banco com outra empresa de verdade: pelo menos nunca a que não tem portal nenhum.
      igual((await empresaPrincipal("growatt"))?.id === outra.id, false, "nunca a empresa sem portal");
    }
  } finally {
    await db.delete(schema.alerta).where(inArray(schema.alerta.empresaId, ids));
    await db.delete(schema.ordemServico).where(inArray(schema.ordemServico.empresaId, ids));
    await db.delete(schema.empresa).where(inArray(schema.empresa.id, ids));
    console.log("\nDados de teste apagados.");
  }
  console.log(falhas === 0 ? `\n✓ ${total} conferências, nenhuma falha.` : `\n✗ ${falhas} de ${total} falharam.`);
  process.exit(falhas === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

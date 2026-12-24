import "dotenv/config";

import { limparAvisosAntigos } from "@/avisos/avisos";
import { db } from "@/db";
import { anexosPendentes, avisosNoCelular, conferirCopias, ultimaRodada } from "@/sistema/vigia";
import type { Verificacao } from "@/sistema/saude";

import { rotinaDaEmpresa } from "./diaria";

/**
 * A rotina do dia, chamada no fim de cada rodada do coletor (`atualizar.ts`).
 * O que ela faz está em `diaria.ts`.
 *
 *   npm run rotina              (faz)
 *   npm run rotina -- --simular (só mostra o que faria, sem gravar nem avisar)
 *
 * Desligar: `ROTINA_DIARIA=0` no `.env`.
 */
const SIMULAR = process.argv.includes("--simular");

async function main() {
  if (process.env.ROTINA_DIARIA === "0") {
    console.log("Rotina do dia desligada (ROTINA_DIARIA=0).");
    return;
  }
  const servidor: Verificacao[] = [await anexosPendentes(), ...conferirCopias()];
  const rodada = ultimaRodada();
  if (rodada) servidor.push(rodada);
  const celulares = await avisosNoCelular();
  if (celulares) servidor.push(celulares);

  const empresas = await db.query.empresa.findMany({ columns: { id: true, nome: true } });
  for (const empresa of empresas) {
    const { feito, falhas } = await rotinaDaEmpresa(empresa.id, servidor, { simular: SIMULAR });
    console.log(`${empresa.nome}: ${feito.length ? `${feito.length} ${SIMULAR ? "a fazer" : "feitos"}` : "nada a avisar agora"}.`);
    for (const f of feito) console.log(`  ${f}`);
    for (const f of falhas) console.error(`  FALHOU — ${f}`);
    if (falhas.length) process.exitCode = 1;
  }
  if (!SIMULAR) {
    const apagados = await limparAvisosAntigos();
    if (apagados) console.log(`${apagados} avisos antigos apagados.`);
  }
}

main()
  .catch((e) => {
    console.error("Falhou:", e instanceof Error ? e.message.split("\nparams:")[0] : e);
    process.exitCode = 1;
  })
  .finally(() => process.exit());

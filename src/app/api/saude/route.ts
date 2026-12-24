import { sql } from "drizzle-orm";

import { db } from "@/db";
import { accessToken, driveConfigurado } from "@/documentos/drive";
import { lerEstadoColetor } from "@/sistema/alertas";
import { verificarColetor, verificarPortais, type Verificacao } from "@/sistema/saude";
import { anexosPendentes, avisosNoCelular, conferirCopias, contasQueColetam } from "@/sistema/vigia";

export const dynamic = "force-dynamic";

/**
 * A saúde do sistema, para um monitor externo.
 *
 *   GET /api/saude → 200 se tudo bem, 503 se algo precisa de atenção
 *
 * Sem login de propósito: o monitor não tem sessão. Por isso o corpo só diz o
 * nome de cada verificação e uma frase curta — nada de endereço, credencial ou
 * dado de cliente. O Drive é conferido no máximo a cada 5 minutos, e a chave do
 * push a cada 30, para um monitor chamando de minuto em minuto não virar uma
 * consulta ao Google por minuto.
 */

let driveCache: { quando: number; resultado: Verificacao } | null = null;
let pushCache: { quando: number; resultado: Verificacao } | null = null;

async function verificarBanco(): Promise<Verificacao> {
  try {
    await Promise.race([
      db.execute(sql`select 1`),
      new Promise((_, rejeitar) => setTimeout(() => rejeitar(new Error("demorou")), 5_000)),
    ]);
    return { nome: "banco", ok: true, detalhe: "respondendo" };
  } catch {
    return { nome: "banco", ok: false, detalhe: "não respondeu" };
  }
}

async function verificarDrive(): Promise<Verificacao> {
  if (driveCache && Date.now() - driveCache.quando < 300_000) return driveCache.resultado;
  let resultado: Verificacao;
  if (!driveConfigurado()) {
    resultado = { nome: "drive", ok: false, detalhe: "não configurado" };
  } else {
    try {
      await Promise.race([
        accessToken(),
        new Promise((_, rejeitar) => setTimeout(() => rejeitar(new Error("demorou")), 8_000)),
      ]);
      resultado = { nome: "drive", ok: true, detalhe: "autorizado" };
    } catch {
      // O texto do erro pode ter detalhe da credencial: fica no log, não na resposta.
      resultado = { nome: "drive", ok: false, detalhe: "o Google recusou a autorização — veja o log do site" };
    }
  }
  driveCache = { quando: Date.now(), resultado };
  return resultado;
}

/** Sem resposta da Google ou da Apple não é problema daqui: quem tem defeito é a chave. */
async function verificarCelulares(): Promise<Verificacao> {
  if (pushCache && Date.now() - pushCache.quando < 1_800_000) return pushCache.resultado;
  const demorou = new Promise<null>((resolver) => setTimeout(() => resolver(null), 8_000));
  const resultado = (await Promise.race([avisosNoCelular(), demorou])) ?? { nome: "avisos no celular", ok: true, detalhe: "sem resposta agora" };
  pushCache = { quando: Date.now(), resultado };
  return resultado;
}

/** Uma consulta que falha vira uma linha da resposta, e não um erro 500 sem explicação. */
async function conferir(nome: string, fazer: () => Promise<Verificacao>): Promise<Verificacao> {
  try {
    return await fazer();
  } catch {
    return { nome, ok: false, detalhe: "não deu para conferir" };
  }
}

/** Só o nome do fabricante: o apelido da conta é de quem cadastrou, e esta rota é pública. */
async function coletaDosPortais(): Promise<Verificacao> {
  const contas = await contasQueColetam();
  return verificarPortais(contas.map((c) => ({ apelido: c.fabricante, ultimaColetaEm: c.ultimaColetaEm })));
}

export async function GET() {
  // Todas juntas: em fila, a demora de uma somava na da outra, e quem pergunta
  // (o monitor, o `deploy.sh`) desiste em 15 segundos.
  const verificacoes = [
    ...(await Promise.all([
      verificarBanco(),
      verificarDrive(),
      conferir("anexos esperando o Drive", anexosPendentes),
      conferir("avisos no celular", verificarCelulares),
      verificarColetor(lerEstadoColetor()),
      conferir("coleta dos portais", coletaDosPortais),
    ])),
    ...conferirCopias(),
  ];
  const ok = verificacoes.every((v) => v.ok);
  return Response.json(
    { status: ok ? "ok" : "atencao", verificacoes },
    { status: ok ? 200 : 503, headers: { "cache-control": "no-store", "x-robots-tag": "noindex" } },
  );
}

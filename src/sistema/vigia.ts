import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { and, desc, eq, like, sql } from "drizzle-orm";

import { assuntoResolvido, avisarFuncoes } from "@/avisos/avisos";
import { TEM_COLETOR } from "@/collectors/rotulos";
import { db, schema } from "@/db";
import { lerEstadoEnvio } from "@/db/backup-remoto";
import { senhaDoBackup } from "@/db/cofre-backup";
import { diaDe } from "@/estoque/analise";
import { conferirApns } from "@/push/apns";
import { conferirFcm } from "@/push/fcm";

import { lerEstadoColetor, usoDoDisco } from "./alertas";
import {
  LIMITES,
  verificarAnexosPendentes,
  verificarBackupExterno,
  verificarBackupLocal,
  verificarColetor,
  verificarDisco,
  verificarPush,
  type Verificacao,
} from "./saude";

/**
 * A vigia do que roda sozinho. As contas moram em `saude.ts`; aqui, onde buscar
 * cada coisa. Serve a dois: a rota `/api/saude`, para o monitor de fora, e a
 * rotina de hora em hora (`rotina/diaria.ts`), que avisa a equipe no sino.
 */

/**
 * As contas que precisam estar coletando: ativas, com usina na conta e de um
 * portal que o sistema lê. A conta criada só para guardar o cadastro de uma
 * usina (portal sem coletor) nunca coletou, e não parou.
 */
export async function contasQueColetam(empresaId?: string) {
  const { contaPortal } = schema;
  const contas = await db
    .select({
      id: contaPortal.id,
      fabricante: contaPortal.fabricante,
      apelido: contaPortal.apelido,
      ultimaColetaEm: contaPortal.ultimaColetaEm,
      criadoEm: contaPortal.criadoEm,
    })
    .from(contaPortal)
    .where(
      and(
        eq(contaPortal.ativa, true),
        empresaId ? eq(contaPortal.empresaId, empresaId) : undefined,
        sql`exists (select 1 from vinculo_portal v join usina u on u.id = v.usina_id
          where v.conta_portal_id = ${contaPortal.id} and u.arquivada_em is null)`,
      ),
    );
  return contas.filter((c) => c.ultimaColetaEm || TEM_COLETOR.has(c.fabricante));
}

export async function anexosPendentes(): Promise<Verificacao> {
  const [r] = await db
    .select({ quantidade: sql<number>`count(*)::int`, maisAntigo: sql<string | null>`min(${schema.osAnexo.criadoEm})` })
    .from(schema.osAnexo)
    .where(like(schema.osAnexo.caminho, "pendente://%"));
  return verificarAnexosPendentes({ quantidade: r.quantidade, maisAntigo: r.maisAntigo ? new Date(r.maisAntigo) : null });
}

export function copiaLocalMaisNova(): number | null {
  try {
    const tempos = readdirSync("backups")
      .filter((n) => n.startsWith("selebi-") && n.endsWith(".sql.gz"))
      .map((n) => statSync(join("backups", n)).mtimeMs);
    return tempos.length ? Math.max(...tempos) : null;
  } catch {
    return null;
  }
}

/**
 * O celular da equipe ainda toca? Quem manda push nunca lança, para a OS não
 * falhar por causa do aviso. Por isso a chave apagada ou trocada só ia para o
 * log: os celulares paravam de tocar, e ninguém ficava sabendo.
 */
export async function avisosNoCelular(): Promise<Verificacao | null> {
  const { aparelhoPush } = schema;
  const aparelhos = await db
    .select({ plataforma: aparelhoPush.plataforma, token: aparelhoPush.token })
    .from(aparelhoPush)
    .orderBy(desc(aparelhoPush.atualizadoEm));
  const doAndroid = aparelhos.find((a) => a.plataforma !== "ios");
  const temIphone = aparelhos.some((a) => a.plataforma === "ios");
  const [android, iphone] = await Promise.all([
    doAndroid ? conferirFcm(doAndroid.token) : ("sem_aparelho" as const),
    temIphone ? conferirApns() : ("sem_aparelho" as const),
  ]);
  return verificarPush({ android, iphone });
}

/** As cópias de segurança e o disco: o que não depende do banco para responder. */
export function conferirCopias(): Verificacao[] {
  return [
    verificarBackupLocal(copiaLocalMaisNova()),
    verificarBackupExterno(Boolean(senhaDoBackup()), lerEstadoEnvio()),
    verificarDisco(usoDoDisco("/")),
  ];
}

/**
 * O que a última rodada do coletor deixou de fazer. Nulo quando ela é velha: o
 * coletor esteve parado e voltou agora, e quem diz como está é a rodada de agora.
 * O disco sai da lista porque tem o aviso dele.
 */
export function ultimaRodada(agora = new Date()): Verificacao | null {
  const estado = lerEstadoColetor();
  if (!estado || agora.getTime() - new Date(estado.fim).getTime() > LIMITES.coletorMs) return null;
  const motivos = estado.motivos.filter((m) => !m.startsWith("disco"));
  return { nome: "coletor", ok: motivos.length === 0, detalhe: motivos.join("; ") || "sem problema" };
}

const PARADO = "servidor:parado:";

/**
 * O coletor é quem roda a rotina, e coletor morto não avisa que morreu: quem
 * percebe é o site. Um aviso por dia aos administradores, até ele voltar.
 */
export async function avisarSeColetorParou(agora = new Date()): Promise<boolean> {
  const estado = lerEstadoColetor();
  // Instalação nova: ainda não houve rodada nenhuma.
  if (!estado) return false;
  const parado = agora.getTime() - new Date(estado.fim).getTime() > LIMITES.coletorMs;
  const empresas = await db.query.empresa.findMany({ columns: { id: true } });
  for (const { id } of empresas) {
    if (!parado) {
      await assuntoResolvido(db, id, PARADO);
      continue;
    }
    const chave = `${PARADO}${diaDe(agora)}`;
    await assuntoResolvido(db, id, PARADO, chave);
    await avisarFuncoes(db, id, ["adm"], {
      tipo: "coleta",
      titulo: "A rotina de hora em hora parou",
      texto:
        `${verificarColetor(estado, agora.getTime()).detalhe.replace(/^a/, "A")}: as usinas não estão sendo vigiadas e o banco não está sendo copiado. ` +
        "No servidor, na pasta do projeto: docker compose up -d coletor",
      link: "/coleta",
      chave,
      celular: true,
    });
  }
  return parado;
}

let vigia: ReturnType<typeof setInterval> | null = null;

/** Chamado uma vez quando o site sobe (`instrumentation.ts`). */
export function iniciarVigia(intervaloMs = 3_600_000): void {
  if (vigia) return;
  vigia = setInterval(() => {
    avisarSeColetorParou().catch((e) => console.error("[vigia] não conferi o coletor:", e instanceof Error ? e.message : e));
  }, intervaloMs);
  vigia.unref();
}

import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * Manda push pelo Firebase Cloud Messaging (API HTTP v1) sem instalar o SDK do
 * Firebase — mesmo raciocínio do Sentry: são duas chamadas HTTP, e o SDK puxaria
 * dezenas de pacotes.
 *
 * A conta de serviço (o `.json` baixado do console do Firebase) fica num arquivo
 * fora do git, apontado por `FIREBASE_CHAVE` (padrão: `estado/firebase-chave.json`,
 * pasta que o `site` já enxerga). Sem o arquivo, nada é enviado e nada quebra.
 */

interface ContaServico {
  project_id: string;
  client_email: string;
  private_key: string;
}

const ESCOPO = "https://www.googleapis.com/auth/firebase.messaging";

let conta: ContaServico | null | undefined;
let acesso: { token: string; venceEm: number } | null = null;

export function contaDeServico(): ContaServico | null {
  if (conta !== undefined) return conta;
  const caminho = process.env.FIREBASE_CHAVE || "estado/firebase-chave.json";
  try {
    const lida = JSON.parse(readFileSync(caminho, "utf8")) as Partial<ContaServico>;
    conta =
      lida.project_id && lida.client_email && lida.private_key
        ? { project_id: lida.project_id, client_email: lida.client_email, private_key: lida.private_key }
        : null;
  } catch {
    conta = null;
  }
  return conta;
}

export function pushConfigurado(): boolean {
  return contaDeServico() !== null;
}

const base64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** O JWT que a Google troca por um token de acesso (válido por 1 hora). */
export function montarAssertiva(c: Pick<ContaServico, "client_email" | "private_key">, agora = Date.now()): string {
  const cabecalho = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const corpo = base64url(
    JSON.stringify({
      iss: c.client_email,
      scope: ESCOPO,
      aud: "https://oauth2.googleapis.com/token",
      iat: Math.floor(agora / 1000),
      exp: Math.floor(agora / 1000) + 3600,
    }),
  );
  const assinatura = createSign("RSA-SHA256").update(`${cabecalho}.${corpo}`).sign(c.private_key);
  return `${cabecalho}.${corpo}.${base64url(assinatura)}`;
}

/** A Google leu a chave e disse não. Rede fora do ar, ou a Google com problema, é outra coisa. */
class ChaveRecusada extends Error {}

async function tokenDeAcesso(c: ContaServico): Promise<string> {
  if (acesso && acesso.venceEm > Date.now() + 60_000) return acesso.token;
  let assertiva: string;
  try {
    assertiva = montarAssertiva(c);
  } catch {
    throw new ChaveRecusada("A chave do Firebase está ilegível.");
  }
  const resposta = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: assertiva,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if ([400, 401, 403].includes(resposta.status)) throw new ChaveRecusada(`Google recusou a chave do Firebase (${resposta.status}).`);
  if (!resposta.ok) throw new Error(`Google não deu o acesso ao Firebase agora (${resposta.status}).`);
  const dados = (await resposta.json()) as { access_token: string; expires_in: number };
  acesso = { token: dados.access_token, venceEm: Date.now() + dados.expires_in * 1000 };
  return acesso.token;
}

export interface Aviso {
  titulo: string;
  corpo: string;
  /** Vai junto: o app usa para abrir a OS ao tocar. */
  dados?: Record<string, string>;
}

/** O corpo que o FCM espera. Alta prioridade é o que fura a economia de bateria. */
export function montarMensagem(token: string, a: Aviso) {
  return {
    message: {
      token,
      notification: { title: a.titulo, body: a.corpo },
      data: a.dados ?? {},
      android: {
        priority: "HIGH",
        notification: { channel_id: "ordens", sound: "default" },
      },
      apns: { headers: { "apns-priority": "10" }, payload: { aps: { sound: "default" } } },
    },
  };
}

export type ResultadoEnvio = "enviado" | "token_invalido" | "falhou";

/** A chave do servidor, e não o aparelho. `sem_resposta`: a Google ou a Apple não respondeu, e isso não diz nada da chave. */
export type EstadoDaChave = "ok" | "sem_aparelho" | "sem_chave" | "recusada" | "sem_resposta";

/**
 * O Firebase disse que este aparelho não existe mais? Só estas duas respostas
 * dizem isso. `INVALID_ARGUMENT` sozinho também é a resposta para uma mensagem
 * mal montada, e um 404 sem `UNREGISTERED` é projeto errado na chave: tratar os
 * dois como "aparelho morto" apagava todos os celulares da equipe de uma vez, e
 * cada um só voltava a receber aviso entrando de novo no app.
 */
export function aparelhoMorreu(corpo: string): boolean {
  return /UNREGISTERED/.test(corpo) || /registration token is not a valid/i.test(corpo);
}

/** O que a resposta do Firebase diz da chave. O 404 sem `UNREGISTERED` é projeto errado nela. */
export function chaveDoFcm(status: number, corpo: string): EstadoDaChave {
  if (status === 401 || status === 403 || (status === 404 && !aparelhoMorreu(corpo))) return "recusada";
  return status === 429 || status >= 500 ? "sem_resposta" : "ok";
}

async function pedirAoFcm(c: ContaServico, pedido: object): Promise<{ ok: boolean; status: number; corpo: string }> {
  const resposta = await fetch(`https://fcm.googleapis.com/v1/projects/${c.project_id}/messages:send`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${await tokenDeAcesso(c)}`,
    },
    body: JSON.stringify(pedido),
    signal: AbortSignal.timeout(10_000),
  });
  return { ok: resposta.ok, status: resposta.status, corpo: await resposta.text() };
}

/**
 * A chave ainda faz este celular tocar? Com `validate_only` a Google confere tudo
 * e não entrega nada. Vai sem título, que é o que o app exige para mostrar um aviso.
 */
export async function conferirFcm(token: string): Promise<EstadoDaChave> {
  const c = contaDeServico();
  if (!c) return "sem_chave";
  try {
    const { status, corpo } = await pedirAoFcm(c, { validate_only: true, message: { token } });
    return chaveDoFcm(status, corpo);
  } catch (e) {
    return e instanceof ChaveRecusada ? "recusada" : "sem_resposta";
  }
}

/** `token_invalido`: o app foi desinstalado ou o token trocou — pode apagar. */
export async function enviarPush(token: string, aviso: Aviso): Promise<ResultadoEnvio> {
  const c = contaDeServico();
  if (!c) return "falhou";
  try {
    const { ok, status, corpo } = await pedirAoFcm(c, montarMensagem(token, aviso));
    if (ok) return "enviado";
    if (aparelhoMorreu(corpo)) return "token_invalido";
    console.warn(`[push] FCM respondeu ${status}: ${corpo.slice(0, 300)}`);
    return "falhou";
  } catch (e) {
    console.warn("[push] não consegui falar com o FCM:", e instanceof Error ? e.message : e);
    return "falhou";
  }
}

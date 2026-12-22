/**
 * A IA do Selebi: o Claude, da Anthropic, pelo SDK oficial. Todo lugar que lê
 * documento com IA passa por aqui: a conta de luz da proposta
 * (`proposta/ler-conta.ts`) e a nota fiscal ou o pedido do estoque
 * (`estoque/ler-documento.ts`).
 *
 * - **Chave**: `ANTHROPIC_API_KEY` no `.env` do servidor (console.anthropic.com
 *   → API Keys). Sem ela, as telas mostram a leitura desligada e o resto do
 *   sistema funciona igual.
 * - **Modelo**: Claude Sonnet 5.5. `IA_MODELO` no `.env` troca sem mexer no
 *   código (por exemplo, `claude-opus-5-5` para mais cuidado, ou um Sonnet novo).
 * - **Resposta**: presa a um esquema Zod (saída estruturada); o SDK confere e
 *   devolve o objeto pronto.
 * - **PDF**: vai inteiro, como documento, e o Claude lê todas as páginas,
 *   inclusive PDF escaneado. Foto vai como imagem (`imagemParaIa`).
 * - **Recusa**: com `fallbacks: "default"`, se o modelo recusar por política, a
 *   própria Anthropic tenta de novo no modelo que ela indica para o caso.
 *
 * O documento tem dado pessoal (nome, endereço, CPF/CNPJ): vai para a
 * Anthropic só nesta chamada, e o Selebi guarda apenas o que vira campo.
 */

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

export const MODELO_PADRAO = "claude-sonnet-5-5";
/** Leitura de documento com pensamento: um PDF grande leva perto de um minuto. */
const ESPERA_MS = 180_000;
/** Foto acima disto é refeita menor: a API recusa imagem acima de 10 MB em base64. */
const IMAGEM_MAXIMA = 3_500_000;
/** O lado maior que o Claude aproveita (acima disso ele mesmo reduz). */
const LADO_MAXIMO = 2_576;

export function iaLigada(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim());
}

export function modeloDaIa(): string {
  return process.env.IA_MODELO?.trim() || MODELO_PADRAO;
}

let cliente: Anthropic | null = null;
function oCliente(): Anthropic {
  cliente ??= new Anthropic({ timeout: ESPERA_MS, maxRetries: 1 });
  return cliente;
}

export type ParteDoPedido = Anthropic.Beta.BetaTextBlockParam | Anthropic.Beta.BetaImageBlockParam | Anthropic.Beta.BetaRequestDocumentBlock;

/** O PDF inteiro, como documento: o Claude lê o texto e a imagem de cada página. */
export function pdfParaIa(conteudo: Uint8Array): ParteDoPedido {
  return { type: "document", source: { type: "base64", media_type: "application/pdf", data: Buffer.from(conteudo).toString("base64") } };
}

/**
 * A foto como imagem para o Claude. Foto grande de celular (acima de ~3,5 MB ou
 * de 2.576 px) é refeita em JPEG menor aqui no servidor; a API recusa acima de
 * 10 MB e reduziria o tamanho de qualquer jeito. Nulo se o formato não servir.
 */
export async function imagemParaIa(conteudo: Uint8Array, mime: string): Promise<ParteDoPedido | null> {
  if (!/^image\/(jpeg|png|webp|gif)$/.test(mime)) return null;
  let dados: Buffer = Buffer.from(conteudo);
  let tipo = mime as "image/jpeg" | "image/png" | "image/webp" | "image/gif";
  const menor = await encolher(dados).catch(() => null);
  if (menor) {
    dados = menor;
    tipo = "image/jpeg";
  }
  // 7 MB vira ~9,5 MB em base64: o limite da API é 10 MB por imagem.
  if (dados.length > 7_000_000) return null;
  return { type: "image", source: { type: "base64", media_type: tipo, data: dados.toString("base64") } };
}

/** JPEG com o lado maior em até 2.576 px; nulo quando a foto já é pequena. */
async function encolher(dados: Buffer): Promise<Buffer | null> {
  const canvas = await import("@napi-rs/canvas");
  const imagem = await canvas.loadImage(dados);
  const escala = Math.min(1, LADO_MAXIMO / Math.max(imagem.width, imagem.height));
  if (escala === 1 && dados.length <= IMAGEM_MAXIMA) return null;
  const largura = Math.max(1, Math.round(imagem.width * escala));
  const altura = Math.max(1, Math.round(imagem.height * escala));
  const tela = canvas.createCanvas(largura, altura);
  const ctx = tela.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, largura, altura);
  ctx.drawImage(imagem, 0, 0, largura, altura);
  return Buffer.from(await tela.encode("jpeg", 85));
}

/**
 * Pergunta ao Claude e devolve a resposta no formato do esquema, ou o motivo
 * de não dar, em palavras para a tela. `oQue` entra nas mensagens de erro
 * ("a conta", "o documento").
 */
export async function perguntarAoClaude<Esquema extends z.ZodType>(pedido: {
  instrucoes: string;
  conteudo: ParteDoPedido[];
  formato: Esquema;
  oQue: string;
}): Promise<{ resposta: z.infer<Esquema> } | { erro: string }> {
  if (!iaLigada()) return { erro: `A leitura com IA não está ligada: falta ANTHROPIC_API_KEY no .env do servidor.` };
  const modelo = modeloDaIa();
  try {
    const r = await oCliente().beta.messages.parse({
      model: modelo,
      max_tokens: 16_000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: pedido.instrucoes,
      output_config: { effort: "high", format: betaZodOutputFormat(pedido.formato) },
      messages: [{ role: "user", content: pedido.conteudo }],
    });
    if (r.stop_reason === "refusal") return { erro: `A IA recusou ler ${pedido.oQue}. Preencha à mão.` };
    if (r.stop_reason === "max_tokens") return { erro: "O arquivo é longo demais para uma leitura só. Envie menos páginas ou preencha à mão." };
    if (r.parsed_output === null || r.parsed_output === undefined) return { erro: `A IA não conseguiu ler ${pedido.oQue}. Preencha à mão.` };
    return { resposta: r.parsed_output as z.infer<Esquema> };
  } catch (e) {
    console.error(`[ia] a leitura falhou (${pedido.oQue}, ${modelo}):`, e instanceof Error ? e.message : e);
    return { erro: erroEmPalavras(e, modelo) };
  }
}

function erroEmPalavras(e: unknown, modelo: string): string {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return "A chave ANTHROPIC_API_KEY foi recusada. Confira no .env do servidor.";
  }
  if (e instanceof Anthropic.NotFoundError) return `O modelo ${modelo} não existe na Anthropic: confira IA_MODELO no .env.`;
  if (e instanceof Anthropic.RateLimitError) return "A IA atingiu o limite de uso agora. Tente de novo em um minuto.";
  if (e instanceof Anthropic.PaymentRequiredError) return "A conta da Anthropic está sem crédito. Recarregue em console.anthropic.com → Billing.";
  if (e instanceof Anthropic.ContentTooLargeError) return "O arquivo é grande demais para a leitura. Envie menos páginas ou uma foto.";
  if (e instanceof Anthropic.BadRequestError) return "A Anthropic recusou o pedido (arquivo ilegível, grande demais ou conta sem crédito). Tente uma foto ou preencha à mão.";
  if (e instanceof Anthropic.APIConnectionTimeoutError) return "A IA demorou demais para responder. Tente de novo.";
  if (e instanceof Anthropic.APIConnectionError) return "Sem conexão com a IA. Tente de novo.";
  if (e instanceof Anthropic.APIError) return `A leitura falhou (erro ${e.status ?? "?"} da IA). Tente de novo.`;
  return "A leitura com IA falhou. Tente de novo.";
}

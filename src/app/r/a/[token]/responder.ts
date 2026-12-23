import type { CodigoDoPortal } from "@/portal/regras";

/**
 * A resposta de um envio do cliente. Com JavaScript, só o código. Sem ele, volta
 * para a página, que mostra a frase daquele código — o endereço leva o código, e
 * nunca um texto.
 */
export function responder(req: Request, token: string, codigo: CodigoDoPortal): Response {
  const cabecalhos = { "cache-control": "no-store", "x-robots-tag": "noindex" };
  if (req.headers.get("accept")?.includes("application/json")) return Response.json({ codigo }, { headers: cabecalhos });
  return new Response(null, {
    status: 303,
    headers: { ...cabecalhos, location: `/acompanhar/${encodeURIComponent(token)}?r=${codigo}#resposta` },
  });
}

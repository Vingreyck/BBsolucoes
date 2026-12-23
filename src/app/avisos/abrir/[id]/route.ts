import { ehUuid } from "@/app-movel/http";
import { exigirUsuario } from "@/auth/sessao";
import { abrirAviso } from "@/avisos/avisos";
import { linkInterno } from "@/avisos/regras";

export const dynamic = "force-dynamic";

/**
 * Abrir um aviso: marca como lido e leva para a tela dele. É um endereço, e não
 * um botão com script, para funcionar igual no sino, na página e no "abrir em
 * outra aba".
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const usuario = await exigirUsuario();
  const { id } = await params;
  const aviso = ehUuid(id) ? await abrirAviso(usuario.id, id) : null;
  return new Response(null, {
    status: 303,
    headers: { location: linkInterno(aviso?.link) ?? "/avisos", "cache-control": "no-store" },
  });
}

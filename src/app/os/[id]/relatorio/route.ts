import { atorDaWebOuNulo, ErroOs } from "@/os/acesso";
import { carregarOs } from "@/os/consultas";
import { gerarRelatorio, nomeDoRelatorio } from "@/os/relatorio";

/** O relatório da OS em PDF, para a equipe. Gerado na hora, nunca guardado. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ator = await atorDaWebOuNulo();
  // Destino relativo: atrás do Caddy, `req.url` é o endereço de dentro do container.
  if (!ator) return new Response(null, { status: 303, headers: { location: "/login" } });
  const { id } = await params;
  try {
    const os = await carregarOs(ator, id);
    const pdf = await gerarRelatorio(os);
    return new Response(new Uint8Array(pdf), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `inline; filename="${nomeDoRelatorio(os)}"`,
        "cache-control": "private, no-store",
      },
    });
  } catch (e) {
    if (e instanceof ErroOs) return new Response(e.message, { status: e.status });
    throw e;
  }
}

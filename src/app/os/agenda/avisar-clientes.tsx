import { BellRing, CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { eq } from "drizzle-orm";

import { db, schema } from "@/db";
import { linkWhatsapp, numeroWhatsapp } from "@/documentos/cobranca";
import type { Ator } from "@/os/acesso";
import { visitasParaConfirmar } from "@/os/aviso-cliente";
import { diasSeguintes, mensagemDaVisita, nomeCurto } from "@/os/mensagem-visita";
import { formatarInstante } from "@/os/relogio";
import { TIPO_ROTULO } from "@/os/tipos";
import { enderecoDoPortal, garantirPortais } from "@/portal/portal";

import { BotaoWhatsapp } from "../../_ui/botao-whatsapp";
import { origemDoSite } from "../../origem";
import { avisarClienteAction } from "../actions";

const DIA_DA_SEMANA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

/**
 * As visitas do próximo dia de trabalho, com a mensagem de confirmação pronta
 * para cada cliente. Visita confirmada é viagem que não se perde: "cliente
 * ausente" é o motivo mais comum de OS não atendida.
 */
export async function AvisarClientes({ ator, agora }: { ator: Ator; agora: Date }) {
  const { dia, visitas } = await visitasParaConfirmar(ator.empresaId, agora);
  if (!dia || !visitas.length) return null;

  const [empresa, portais, origem] = await Promise.all([
    db.query.empresa.findFirst({ where: eq(schema.empresa.id, ator.empresaId), columns: { nome: true } }),
    garantirPortais(ator.empresaId, visitas.flatMap((v) => (v.projetoId ? [v.projetoId] : [])), ator.id),
    origemDoSite(),
  ]);
  const avisados = visitas.filter((v) => v.avisadoEm).length;
  const deQuando = dia === diasSeguintes(agora.toISOString().slice(0, 10))[0] ? "amanhã" : DIA_DA_SEMANA[new Date(`${dia}T00:00:00Z`).getUTCDay()];

  return (
    <section className="confirmar-visitas" aria-labelledby="confirmar-visitas-titulo">
      <h2 id="confirmar-visitas-titulo">
        <BellRing size={16} aria-hidden /> Confirmar as visitas de {deQuando}
        <span className="contador-cinza">
          {avisados} de {visitas.length} {visitas.length === 1 ? "avisado" : "avisados"}
        </span>
      </h2>
      <ul>
        {visitas.map((v) => {
          const hora = v.agendadaPara.toISOString().slice(11, 16);
          const numero = numeroWhatsapp(v.cliente.telefone);
          const portal = v.projetoId ? portais.get(v.projetoId) : null;
          const mensagem = mensagemDaVisita(
            {
              cliente: v.cliente,
              empresa: empresa?.nome ?? "nossa empresa",
              tipo: v.tipo,
              agendadaPara: v.agendadaPara,
              tecnico: v.responsavel?.nome ?? null,
              link: portal ? enderecoDoPortal(origem, portal.token) : null,
            },
            agora,
          );
          return (
            <li key={v.id}>
              <span className="confirmar-visitas-hora">{hora === "00:00" ? "—" : hora}</span>
              <span className="confirmar-visitas-quem">
                <Link href={`/os/${v.id}`}>{v.cliente.nome}</Link>
                <small>
                  {[TIPO_ROTULO[v.tipo] ?? v.tipo, v.cliente.cidade, v.responsavel ? nomeCurto(v.responsavel.nome) : "sem técnico"]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </span>
              {v.avisadoEm && (
                <span className="confirmar-visitas-feito">
                  <CheckCircle2 size={14} aria-hidden /> avisado em {formatarInstante(v.avisadoEm, false)}
                </span>
              )}
              {numero ? (
                <BotaoWhatsapp
                  link={linkWhatsapp(numero, mensagem)}
                  rotulo={v.avisadoEm ? "Avisar de novo" : "Avisar"}
                  classe={v.avisadoEm ? "botao secundario" : "botao botao-whatsapp"}
                  anotar={avisarClienteAction.bind(null, v.id)}
                />
              ) : (
                <span className="nota">Cliente sem telefone</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

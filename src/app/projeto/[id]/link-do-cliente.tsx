import { Eye, Link2, RefreshCw } from "lucide-react";

import { haQuantoTempo, linkWhatsapp, numeroWhatsapp } from "@/documentos/cobranca";
import { formatarInstante } from "@/os/relogio";
import { enderecoDoPortal, type LinkDoPortal } from "@/portal/portal";
import { mensagemDoAcompanhamento } from "@/portal/regras";

import { BotaoDialogo } from "../../_ui/dialogo";
import { BotaoWhatsapp } from "../../_ui/botao-whatsapp";
import { CopiarValor } from "../../documentos/[id]/envio-energisa";
import { anotarLinkDoCliente, trocarLinkDoCliente } from "../actions";

/**
 * O link de acompanhamento deste cliente: mandar pelo WhatsApp, copiar, ver como
 * ele vê e, se foi parar com quem não devia, trocar.
 *
 * Diz também se ele abriu: "abriu ontem" responde se vale cobrar de novo ou se é
 * melhor ligar.
 */
export function LinkDoCliente({
  projetoId,
  cliente,
  telefone,
  empresa,
  origem,
  portal,
  chave,
}: {
  projetoId: string;
  cliente: string;
  telefone: string | null;
  empresa: string;
  origem: string;
  portal: LinkDoPortal;
  /** Muda depois de cada ação: a janelinha volta fechada. */
  chave: string;
}) {
  const link = enderecoDoPortal(origem, portal.token);
  const whatsapp = numeroWhatsapp(telefone);
  return (
    <BotaoDialogo
      key={chave}
      rotulo="Link do cliente"
      icone={<Link2 size={15} aria-hidden />}
      titulo="Link do cliente"
      descricao="Uma página só dele, sem senha: em que passo está o projeto, a visita marcada e o que falta. Ele manda os documentos por ela, e cada um já cai na pasta certa."
    >
      <div className="link-do-cliente">
        <p className="link-do-cliente-endereco">
          <span>{link}</span>
          <CopiarValor valor={link} rotulo="o link do cliente" />
        </p>
        <p className="nota">{situacao(portal)}</p>
        <div className="link-do-cliente-acoes">
          {whatsapp ? (
            <BotaoWhatsapp
              link={linkWhatsapp(whatsapp, mensagemDoAcompanhamento({ cliente, empresa, link }))}
              rotulo={portal.enviadoEm ? "Mandar de novo" : "Mandar no WhatsApp"}
              anotar={anotarLinkDoCliente.bind(null, projetoId)}
            />
          ) : (
            <span className="nota">Sem telefone válido no cadastro: copie o link e mande por outro caminho.</span>
          )}
          <a className="botao secundario" href={link} target="_blank" rel="noreferrer">
            <Eye size={15} aria-hidden /> Ver como ele vê
          </a>
        </div>
        <details className="dobra-limpa">
          <summary>O link foi parar com quem não devia?</summary>
          <p className="nota">
            Troque: o antigo para de abrir na hora. O do contrato e os dos relatórios deste projeto trocam junto, porque
            têm o CPF e o endereço. Depois, mande o novo ao cliente.
          </p>
          <form action={trocarLinkDoCliente.bind(null, projetoId)}>
            <button type="submit" className="botao secundario">
              <RefreshCw size={15} aria-hidden /> Trocar o link
            </button>
          </form>
        </details>
      </div>
    </BotaoDialogo>
  );
}

function situacao(p: LinkDoPortal): string {
  if (p.ultimaVisitaEm) {
    const quando = haQuantoTempo(p.ultimaVisitaEm);
    return p.visitas > 1 ? `O cliente já abriu ${p.visitas} vezes, a última ${quando}.` : `O cliente abriu ${quando}.`;
  }
  return p.enviadoEm
    ? `Mandado em ${formatarInstante(p.enviadoEm, false)}. O cliente ainda não abriu.`
    : "Ainda não foi mandado ao cliente.";
}

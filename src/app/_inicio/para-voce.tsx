import {
  AlarmClock,
  AlertOctagon,
  BadgeCheck,
  CalendarCheck,
  CalendarDays,
  CalendarPlus,
  CheckCircle2,
  ChevronRight,
  FileClock,
  FileSearch,
  Hourglass,
  MessageCircle,
  PackageCheck,
  PackageX,
  Receipt,
  Scale,
  ShoppingCart,
  Timer,
  UserPlus,
  type LucideIcon,
} from "lucide-react";

import type { Assunto, ItemDoDia } from "@/rotina/regras";

const ICONE: Record<Assunto, LucideIcon> = {
  visita: CalendarCheck,
  atrasada: AlarmClock,
  agendar: CalendarPlus,
  agenda: CalendarDays,
  proposta: FileClock,
  cobrar: MessageCircle,
  conferir: FileSearch,
  concessionaria: BadgeCheck,
  prazo: Timer,
  parado: Hourglass,
  usina: AlertOctagon,
  acesso: UserPlus,
  compra: ShoppingCart,
  separar: PackageCheck,
  material: PackageX,
  nota: Receipt,
  saldo: Scale,
};

/** O que cabe sem empurrar o resto do Início para baixo da dobra. */
const A_VISTA = 6;

/**
 * O que espera por quem abriu a página: as mesmas linhas do aviso da manhã,
 * contadas de novo agora (`rotina/regras.ts`). Cada uma abre a tela onde se resolve.
 */
export function ParaVoce({ itens }: { itens: ItemDoDia[] }) {
  const resto = itens.length - A_VISTA;
  return (
    <section className="para-voce" aria-labelledby="para-voce-titulo">
      <h2 id="para-voce-titulo">Para você hoje</h2>
      {itens.length === 0 ? (
        <p className="para-voce-em-dia">
          <CheckCircle2 size={16} aria-hidden /> Nada esperando por você agora.
        </p>
      ) : (
        <>
          <Lista itens={itens.slice(0, A_VISTA)} />
          {resto > 0 && (
            <details>
              <summary>{resto === 1 ? "Mostrar mais 1" : `Mostrar mais ${resto}`}</summary>
              <Lista itens={itens.slice(A_VISTA)} />
            </details>
          )}
        </>
      )}
    </section>
  );
}

function Lista({ itens }: { itens: ItemDoDia[] }) {
  return (
    <ul>
      {itens.map((item) => {
        const Icone = ICONE[item.assunto];
        return (
          <li key={item.assunto}>
            <a href={item.link} className={`para-voce-item tom-${item.tom}`}>
              <span className="para-voce-icone" aria-hidden>
                <Icone size={16} />
              </span>
              <span className="para-voce-texto">
                <strong>{item.texto}</strong>
                {item.detalhe && <small>{item.detalhe}</small>}
              </span>
              <ChevronRight size={16} aria-hidden />
            </a>
          </li>
        );
      })}
    </ul>
  );
}

import {
  Bell,
  CalendarClock,
  ClipboardList,
  Eye,
  FileCheck,
  KanbanSquare,
  ListTodo,
  Package,
  RefreshCw,
  UserPlus,
  type LucideIcon,
} from "lucide-react";

import type { TipoAviso } from "@/avisos/regras";

const ICONES: Record<TipoAviso, LucideIcon> = {
  etapa: KanbanSquare,
  os: ClipboardList,
  proposta: Eye,
  documento: FileCheck,
  estoque: Package,
  coleta: RefreshCw,
  prazo: CalendarClock,
  resumo: ListTodo,
  acesso: UserPlus,
};

/** O desenho de cada tipo de aviso, no sino e na página. */
export function IconeDoAviso({ tipo }: { tipo: string }) {
  const Icone = ICONES[tipo as TipoAviso] ?? Bell;
  return (
    <span className="aviso-icone" aria-hidden>
      <Icone size={16} />
    </span>
  );
}

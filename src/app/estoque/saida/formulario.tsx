"use client";

import { Check, Plus, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useFormStatus } from "react-dom";

import { chaveDoNome, itemPeloCodigo, quantidadeLegivel } from "@/estoque/regras";

import { lancarSaidaAction } from "../actions";

export interface ItemDaSaida {
  id: string;
  nome: string;
  unidade: string;
  saldo: number;
  codigo: string | null;
  ean: string | null;
}

export interface DestinoDaSaida {
  clienteId: string;
  projetoId: string | null;
  rotulo: string;
}

interface Motivo {
  valor: string;
  rotulo: string;
  exigeCliente: boolean;
}

interface Linha {
  id: number;
  busca: string;
  itemId: string | null;
  quantidade: string;
}

let proxima = 1;
const nova = (): Linha => ({ id: proxima++, busca: "", itemId: null, quantidade: "" });

function Enviar({ pronto, total }: { pronto: boolean; total: number }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="botao" disabled={pending || !pronto}>
      {pending ? <span className="pc-girando" aria-hidden /> : <Check size={15} aria-hidden />}
      {pending ? "Lançando…" : total > 1 ? `Dar saída em ${total} itens` : "Dar saída"}
    </button>
  );
}

/**
 * A saída avulsa: um ou vários itens, o motivo e para quem foi. O item se
 * escolhe pelo nome (a lista sugere enquanto digita) ou pelo leitor de código
 * de barras, que digita o código e dá Enter. Venda e obra pedem o cliente.
 */
export function FormularioDeSaida({ itens, destinos, motivos }: { itens: ItemDaSaida[]; destinos: DestinoDaSaida[]; motivos: Motivo[] }) {
  const [linhas, setLinhas] = useState<Linha[]>(() => [nova()]);
  const [motivo, setMotivo] = useState(motivos[0]?.valor ?? "venda");
  const [destinoTexto, setDestinoTexto] = useState("");
  const porNome = useMemo(() => new Map(itens.map((i) => [chaveDoNome(i.nome), i])), [itens]);
  const porId = useMemo(() => new Map(itens.map((i) => [i.id, i])), [itens]);
  const destino = destinos.find((d) => d.rotulo === destinoTexto) ?? null;
  const exige = motivos.find((m) => m.valor === motivo)?.exigeCliente ?? false;

  const prontas = linhas.filter((l) => l.itemId && Number(l.quantidade.replace(",", ".")) > 0);
  const pronto = prontas.length > 0 && prontas.length === linhas.filter((l) => l.busca.trim() || l.quantidade).length && (!exige || Boolean(destino));

  function escolher(id: number, texto: string) {
    const item = porNome.get(chaveDoNome(texto)) ?? itemPeloCodigo(texto, itens);
    setLinhas((ls) => ls.map((l) => (l.id === id ? { ...l, busca: item ? item.nome : texto, itemId: item?.id ?? null } : l)));
  }

  return (
    <form action={lancarSaidaAction} className="pilha">
      <input type="hidden" name="linhas" value={linhas.length} />
      <input type="hidden" name="clienteId" value={destino?.clienteId ?? ""} />
      <input type="hidden" name="projetoId" value={destino?.projetoId ?? ""} />
      <datalist id="es-saida-itens">
        {itens.map((i) => (
          <option key={i.id} value={i.nome}>
            {quantidadeLegivel(i.saldo)} {i.unidade} no estoque
          </option>
        ))}
      </datalist>
      <datalist id="es-saida-destinos">
        {destinos.map((d) => (
          <option key={`${d.clienteId}-${d.projetoId ?? ""}`} value={d.rotulo} />
        ))}
      </datalist>

      <div className="es-cabecalho-form">
        <label>
          Motivo
          <select className="es-campo" name="motivo" value={motivo} onChange={(e) => setMotivo(e.target.value)}>
            {motivos.map((m) => (
              <option key={m.valor} value={m.valor}>
                {m.rotulo}
              </option>
            ))}
          </select>
        </label>
        <label>
          Cliente ou obra {exige ? <span className="texto-perigo">*</span> : <small className="fraco">(opcional)</small>}
          <input
            className="es-campo"
            list="es-saida-destinos"
            value={destinoTexto}
            onChange={(e) => setDestinoTexto(e.target.value)}
            placeholder="Digite o nome do cliente…"
            autoComplete="off"
            aria-invalid={exige && destinoTexto !== "" && !destino}
          />
          {destinoTexto && !destino && <small className="texto-perigo">Escolha um da lista.</small>}
        </label>
      </div>

      <div className="es-linhas">
        <div className="es-linhas-topo" aria-hidden>
          <span>Item (nome ou código de barras)</span>
          <span className="num">Quantidade</span>
          <span>Unidade</span>
          <span />
        </div>
        {linhas.map((l, n) => {
          const item = l.itemId ? porId.get(l.itemId) : undefined;
          const q = Number(l.quantidade.replace(",", "."));
          return (
            <div className="es-linha" key={l.id}>
              <input
                className="es-campo"
                list="es-saida-itens"
                value={l.busca}
                onChange={(e) => escolher(l.id, e.target.value)}
                onKeyDown={(e) => {
                  // O leitor de código de barras digita e dá Enter: não envia o formulário.
                  if (e.key === "Enter") {
                    e.preventDefault();
                    escolher(l.id, (e.target as HTMLInputElement).value);
                  }
                }}
                placeholder="Ex.: Conector MC4"
                aria-label={`Item da linha ${n + 1}`}
                autoComplete="off"
                aria-invalid={Boolean(l.busca.trim()) && !item}
              />
              <input type="hidden" name={`item_${n}`} value={l.itemId ?? ""} />
              <input
                className="es-campo num"
                name={`quantidade_${n}`}
                inputMode="decimal"
                value={l.quantidade}
                onChange={(e) => setLinhas((ls) => ls.map((x) => (x.id === l.id ? { ...x, quantidade: e.target.value } : x)))}
                placeholder="0"
                aria-label={`Quantidade da linha ${n + 1}`}
              />
              <span className="es-campo es-campo-fixo">{item?.unidade ?? "—"}</span>
              <button
                type="button"
                className="es-remover"
                onClick={() => setLinhas((ls) => (ls.length > 1 ? ls.filter((x) => x.id !== l.id) : [nova()]))}
                aria-label={`Tirar a linha ${n + 1}`}
                title="Tirar a linha"
              >
                <X size={15} aria-hidden />
              </button>
              {l.busca.trim() && (
                <span className={`es-linha-novo${item ? " existe" : ""}`}>
                  {item
                    ? `No estoque: ${quantidadeLegivel(item.saldo)} ${item.unidade}${q > item.saldo ? " · vai ficar negativo" : ""}`
                    : "Não está no estoque: escolha um item da lista"}
                </span>
              )}
            </div>
          );
        })}
        <button type="button" className="es-adicionar" onClick={() => setLinhas((ls) => [...ls, nova()])}>
          <Plus size={15} aria-hidden /> Adicionar outro item
        </button>
      </div>

      <label className="es-cabecalho-form">
        <span>
          Observação <small className="fraco">(opcional)</small>
        </span>
        <input className="es-campo" name="observacao" maxLength={500} placeholder="Ex.: nota de venda 123, troca na garantia do inversor…" />
      </label>

      <div className="es-barra-fixa">
        <p>
          {exige && !destino ? (
            <>Para {motivos.find((m) => m.valor === motivo)?.rotulo.toLowerCase()}, diga o cliente ou a obra.</>
          ) : (
            <>
              <strong>{prontas.length}</strong> {prontas.length === 1 ? "item sai" : "itens saem"} do estoque
              {destino ? ` · ${destino.rotulo}` : ""}.
            </>
          )}
        </p>
        <div className="es-barra-botoes">
          <Enviar pronto={pronto} total={prontas.length} />
        </div>
      </div>
    </form>
  );
}

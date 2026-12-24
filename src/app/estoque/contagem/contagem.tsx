"use client";

import { Check, ScanBarcode, Search, Trash2, Truck, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useFormStatus } from "react-dom";

import { chaveDoNome, eanValido, itemPeloCodigo, quantidadeLegivel } from "@/estoque/regras";

import { lancarContagemAction } from "../actions";

export interface ItemDaContagem {
  id: string;
  nome: string;
  unidade: string;
  saldo: number;
  codigo: string | null;
  ean: string | null;
  /** Quanto está com as equipes: previsto de OS em atendimento, ainda não registrado. */
  emCampo: number;
}

interface Contado {
  itemId: string;
  contado: string;
  /** Código lido para um item que não tinha: vai ser gravado nele. */
  ean: string | null;
  /** Quando foi contado: o que entrar ou sair depois disso não se perde ao fechar. */
  em?: number;
}

interface Rascunho {
  idCliente: string;
  contados: Contado[];
  /** Já foi mandada para o servidor, que pode ter aceitado ou não. */
  enviada?: boolean;
}

function novoRascunho(): Rascunho {
  return { idCliente: crypto.randomUUID(), contados: [] };
}

function Enviar({ total }: { total: number }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="botao" disabled={pending || total === 0}>
      {pending ? <span className="pc-girando" aria-hidden /> : <Check size={15} aria-hidden />}
      {pending ? "Lançando…" : `Fechar a contagem (${total})`}
    </button>
  );
}

/**
 * A contagem de inventário no site. O leitor de código de barras (o de mão,
 * USB ou Bluetooth) digita o código e dá Enter no campo de cima: o item sobe
 * para a lista com +1 a cada leitura, ou o campo da quantidade fica pronto
 * para digitar o total. Código que nenhum item tem pede para escolher o item,
 * e fica gravado nele.
 *
 * O que foi contado fica guardado neste navegador até o servidor aceitar: a
 * contagem da loja inteira pode levar a tarde, e a sessão pode vencer no meio.
 */
export function Contagem({
  itens,
  usuarioId,
  fechadas,
  osEmCampo,
}: {
  itens: ItemDaContagem[];
  usuarioId: string;
  /** As contagens desta pessoa que o servidor já lançou: o rascunho delas não volta. */
  fechadas: string[];
  /** As OS em atendimento com material previsto que ninguém registrou ainda. */
  osEmCampo: string[];
}) {
  // Por pessoa: no computador da loja, a contagem de um não aparece para o outro.
  const CHAVE = `selebi-contagem-${usuarioId}`;
  const [rascunho, setRascunho] = useState<Rascunho | null>(null);
  const [leitura, setLeitura] = useState("");
  const [recado, setRecado] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);
  const [desconhecido, setDesconhecido] = useState<string | null>(null);
  const [ligarA, setLigarA] = useState("");
  const campoLeitura = useRef<HTMLInputElement>(null);
  const campoEnviadoEm = useRef<HTMLInputElement>(null);
  const campos = useRef(new Map<string, HTMLInputElement>());
  const porId = useMemo(() => new Map(itens.map((i) => [i.id, i])), [itens]);
  const porNome = useMemo(() => new Map(itens.map((i) => [chaveDoNome(i.nome), i])), [itens]);

  useEffect(() => {
    try {
      const salvo = JSON.parse(localStorage.getItem(CHAVE) ?? "null") as Rascunho | null;
      const vale = salvo && Array.isArray(salvo.contados) && salvo.idCliente && !fechadas.includes(salvo.idCliente);
      setRascunho(vale ? salvo : novoRascunho());
    } catch {
      setRascunho(novoRascunho());
    }
  }, []);
  useEffect(() => {
    if (!rascunho) return;
    try {
      localStorage.setItem(CHAVE, JSON.stringify(rascunho));
    } catch {
      // navegador sem armazenamento: só não guarda.
    }
  }, [rascunho]);

  if (!rascunho) return <p className="nota">Abrindo a contagem…</p>;
  const contados = rascunho.contados;
  // Itens apagados no meio da contagem saem da lista.
  const validos = contados.filter((c) => porId.has(c.itemId));

  /** O que mudar depois de mandada é outra contagem: com o mesmo id, o servidor a daria por já lançada. */
  function mexer(bloco: (contados: Contado[]) => Contado[]) {
    setRascunho((r) => (r ? { idCliente: r.enviada ? crypto.randomUUID() : r.idCliente, contados: bloco(r.contados) } : r));
  }

  function somar(itemId: string, ean: string | null, mais = 1) {
    mexer((contados) => {
      const ja = contados.find((c) => c.itemId === itemId);
      const resto = contados.filter((c) => c.itemId !== itemId);
      const atual = ja ? Number(ja.contado.replace(",", ".")) || 0 : 0;
      const contado = quantidadeLegivel(atual + mais).replace(/\./g, "");
      return [{ itemId, contado, ean: ja?.ean ?? ean, em: Date.now() }, ...resto];
    });
    // O campo da quantidade fica selecionado: dá para digitar o total direto.
    requestAnimationFrame(() => {
      const campo = campos.current.get(itemId);
      campo?.focus();
      campo?.select();
    });
  }

  function ler(texto: string) {
    const t = texto.trim();
    if (!t) return;
    const item = itemPeloCodigo(t, itens) ?? porNome.get(chaveDoNome(t));
    setLeitura("");
    if (item) {
      somar(item.id, null);
      setRecado({ tipo: "ok", texto: `${item.nome}: +1` });
      setDesconhecido(null);
    } else if (eanValido(t)) {
      setDesconhecido(eanValido(t));
      setRecado(null);
    } else {
      setRecado({ tipo: "erro", texto: `Nenhum item com “${t}”. Procure pelo nome na lista.` });
    }
  }

  function mudar(itemId: string, contado: string) {
    mexer((contados) => contados.map((c) => (c.itemId === itemId ? { ...c, contado, em: Date.now() } : c)));
  }

  function aoMandar() {
    if (campoEnviadoEm.current) campoEnviadoEm.current.value = new Date().toISOString();
    setRascunho((r) => (r ? { ...r, enviada: true } : r));
  }

  function voltarAoLeitor() {
    campoLeitura.current?.focus();
  }

  const diferencas = validos.filter((c) => {
    const item = porId.get(c.itemId)!;
    const n = Number(c.contado.replace(",", "."));
    return Number.isFinite(n) && Math.abs(n - item.saldo) >= 0.0005;
  }).length;

  return (
    <form action={lancarContagemAction} className="pilha" onSubmit={aoMandar}>
      <input type="hidden" name="idCliente" value={rascunho.idCliente} />
      <input type="hidden" name="enviadoEm" ref={campoEnviadoEm} />
      <input
        type="hidden"
        name="contados"
        value={JSON.stringify(
          validos.map((c) => ({
            itemId: c.itemId,
            contado: c.contado,
            ean: c.ean,
            contadoEm: c.em ? new Date(c.em).toISOString() : undefined,
          })),
        )}
      />
      <datalist id="es-contagem-itens">
        {itens.map((i) => (
          <option key={i.id} value={i.nome} />
        ))}
      </datalist>

      {osEmCampo.length > 0 && (
        <p className="es-explica">
          <Truck size={16} aria-hidden />
          <span>
            {osEmCampo.length === 1 ? `A OS ${osEmCampo[0]} está em campo` : `As OS ${osEmCampo.join(", ")} estão em campo`} com material
            ainda não registrado. Os itens marcados com <strong>em campo</strong> devem ser contados depois que o técnico registrar o que
            usou. Contados agora, eles saem do saldo duas vezes.
          </span>
        </p>
      )}

      <div className="es-leitor">
        <span className="es-leitor-icone" aria-hidden>
          <ScanBarcode size={22} />
        </span>
        <label className="es-leitor-campo">
          <span>Passe o leitor ou digite o código / o nome e dê Enter</span>
          <span className="campo-busca">
            <Search size={15} aria-hidden />
            <input
              ref={campoLeitura}
              className="es-campo"
              list="es-contagem-itens"
              value={leitura}
              onChange={(e) => setLeitura(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  ler(leitura);
                }
              }}
              placeholder="7891234567895 ou Conector MC4"
              autoFocus
              autoComplete="off"
              aria-label="Código de barras ou nome do item"
            />
          </span>
        </label>
        {recado && (
          <p className={`es-leitor-recado ${recado.tipo}`} role="status">
            {recado.texto}
          </p>
        )}
      </div>

      {desconhecido && (
        <div className="es-explica es-desconhecido" role="alert">
          <span>
            O código <strong>{desconhecido}</strong> não é de nenhum item. De qual item é? Ele fica gravado, e a próxima leitura já acha.
          </span>
          <div className="es-desconhecido-acoes">
            <input
              className="es-campo"
              list="es-contagem-itens"
              value={ligarA}
              onChange={(e) => setLigarA(e.target.value)}
              placeholder="Nome do item"
              aria-label="Item deste código"
            />
            <button
              type="button"
              className="botao secundario"
              disabled={!porNome.get(chaveDoNome(ligarA))}
              onClick={() => {
                const item = porNome.get(chaveDoNome(ligarA));
                if (!item) return;
                somar(item.id, desconhecido);
                setRecado({ tipo: "ok", texto: `${item.nome}: código gravado ao fechar, +1` });
                setDesconhecido(null);
                setLigarA("");
              }}
            >
              Ligar e contar
            </button>
            <button type="button" className="botao-icone" onClick={() => setDesconhecido(null)} aria-label="Deixar para lá">
              <X size={15} aria-hidden />
            </button>
          </div>
        </div>
      )}

      {validos.length === 0 ? (
        <p className="nota">
          Nada contado ainda. Cada leitura soma 1; para lançar o total de uma vez, leia uma vez e digite a quantidade. O que não for
          contado fica como está.
        </p>
      ) : (
        <div className="es-conf-wrap">
          <table className="es-conf es-contagem-tabela">
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">No sistema</th>
                <th className="num col-qtd">Contado</th>
                <th className="num">Diferença</th>
                <th className="col-x" />
              </tr>
            </thead>
            <tbody>
              {validos.map((c) => {
                const item = porId.get(c.itemId)!;
                const n = Number(c.contado.replace(",", "."));
                const dif = Number.isFinite(n) && c.contado.trim() ? n - item.saldo : null;
                return (
                  <tr key={c.itemId}>
                    <td>
                      <div className="es-item">
                        <strong>{item.nome}</strong>
                        <span className="es-item-meta">
                          {item.emCampo > 0 && (
                            <span className="texto-atencao">
                              {quantidadeLegivel(item.emCampo)} {item.unidade} em campo
                            </span>
                          )}
                          {(c.ean ?? item.ean) && <span>cód. barras {c.ean ?? item.ean}</span>}
                          {c.ean && !item.ean && <span>novo, será gravado</span>}
                        </span>
                      </div>
                    </td>
                    <td className="num fraco">
                      {quantidadeLegivel(item.saldo)} {item.unidade}
                    </td>
                    <td>
                      <input
                        ref={(el) => {
                          if (el) campos.current.set(c.itemId, el);
                          else campos.current.delete(c.itemId);
                        }}
                        className="es-campo num"
                        inputMode="decimal"
                        value={c.contado}
                        onChange={(e) => mudar(c.itemId, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            voltarAoLeitor();
                          }
                        }}
                        aria-label={`Contado de ${item.nome}`}
                      />
                    </td>
                    <td className="num">
                      {dif === null ? (
                        "—"
                      ) : Math.abs(dif) < 0.0005 ? (
                        <span className="fraco">confere</span>
                      ) : (
                        <span className={`es-saldo-valor${dif < 0 ? " texto-perigo" : ""}`}>
                          {dif > 0 ? "+" : ""}
                          {quantidadeLegivel(dif)}
                        </span>
                      )}
                    </td>
                    <td className="col-x">
                      <button
                        type="button"
                        className="es-remover"
                        onClick={() => mexer((contados) => contados.filter((x) => x.itemId !== c.itemId))}
                        aria-label={`Tirar ${item.nome} da contagem`}
                        title="Tirar da contagem"
                      >
                        <X size={15} aria-hidden />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <label className="es-cabecalho-form">
        <span>
          Observação <small className="fraco">(opcional)</small>
        </span>
        <input className="es-campo" name="observacao" maxLength={300} placeholder="Ex.: contagem de fim de ano, prateleira A" />
      </label>

      <div className="es-barra-fixa">
        <p>
          <strong>{validos.length}</strong> {validos.length === 1 ? "item contado" : "itens contados"} · <strong>{diferencas}</strong>{" "}
          {diferencas === 1 ? "ajuste" : "ajustes"} no saldo. Fica guardado neste navegador até fechar.
        </p>
        <div className="es-barra-botoes">
          <button
            type="button"
            className="botao secundario"
            disabled={validos.length === 0}
            onClick={() => {
              if (confirm("Começar de novo? O que foi contado neste navegador é apagado (nada foi lançado ainda).")) setRascunho(novoRascunho());
            }}
          >
            <Trash2 size={15} aria-hidden /> Recomeçar
          </button>
          <Enviar total={validos.length} />
        </div>
      </div>
    </form>
  );
}

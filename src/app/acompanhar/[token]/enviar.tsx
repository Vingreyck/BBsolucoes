"use client";

import { Camera, FileText, Plus, Send, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { respostaDoPortal } from "@/portal/regras";

const MB = 1024 * 1024;

interface Escolhido {
  arquivo: File;
  /** Endereço local da miniatura, só para foto. */
  foto: string | null;
}

/**
 * Escolher a foto ou o arquivo e mandar.
 *
 * O contrato são várias páginas, e no Android a câmera devolve uma foto por vez:
 * por isso a escolha vai somando, com a miniatura à vista, e só sai no Enviar.
 * Sem JavaScript, é um formulário comum.
 */
export function EnviarDocumento({
  token,
  tipo,
  tipos,
  rotulo,
}: {
  token: string;
  /** O documento pedido. Sem ele, a pessoa escolhe em `tipos`. */
  tipo?: string;
  tipos?: { tipo: string; titulo: string }[];
  /** Para o leitor de tela: "Conta de luz". */
  rotulo: string;
}) {
  const id = useId();
  const formulario = useRef<HTMLFormElement>(null);
  const [escolhidos, setEscolhidos] = useState<Escolhido[]>([]);
  const [progresso, setProgresso] = useState<number | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const enviando = progresso !== null;

  // As miniaturas ocupam memória até serem soltas.
  const guardados = useRef<Escolhido[]>([]);
  guardados.current = escolhidos;
  useEffect(() => () => guardados.current.forEach((e) => e.foto && URL.revokeObjectURL(e.foto)), []);

  function somar(lista: FileList | null) {
    if (!lista?.length) return;
    setErro(null);
    const novos = [...lista].map((arquivo) => ({
      arquivo,
      foto: arquivo.type.startsWith("image/") ? URL.createObjectURL(arquivo) : null,
    }));
    setEscolhidos((atuais) => [...atuais, ...novos]);
  }

  function tirar(i: number) {
    const { foto } = escolhidos[i];
    if (foto) URL.revokeObjectURL(foto);
    setErro(null);
    setEscolhidos((atuais) => atuais.filter((_, n) => n !== i));
  }

  function enviar(e: React.FormEvent) {
    e.preventDefault();
    const falhou = (codigo: string) => {
      setProgresso(null);
      setErro(respostaDoPortal(codigo)?.texto ?? respostaDoPortal("fora")!.texto);
    };
    const total = escolhidos.reduce((t, x) => t + x.arquivo.size, 0);
    if (!escolhidos.length) return falhou("vazio");
    if (escolhidos.length > 12) return falhou("muitos");
    if (total > 40 * MB || escolhidos.some((x) => x.arquivo.size > 20 * MB)) return falhou("grande");

    const dados = new FormData();
    dados.set("tipo", tipo ?? String(new FormData(formulario.current!).get("tipo") ?? ""));
    for (const x of escolhidos) dados.append("arquivo", x.arquivo);

    // XMLHttpRequest, e não fetch: só ele conta quanto do envio já saiu, e foto em
    // rede de celular demora.
    const pedido = new XMLHttpRequest();
    pedido.open("POST", `/r/a/${encodeURIComponent(token)}/documentos`);
    pedido.setRequestHeader("accept", "application/json");
    pedido.upload.onprogress = (p) => p.lengthComputable && setProgresso(Math.round((p.loaded / p.total) * 100));
    pedido.onerror = () => falhou("fora");
    pedido.onload = () => {
      let codigo = "fora";
      try {
        codigo = (JSON.parse(pedido.responseText) as { codigo?: string }).codigo ?? "fora";
      } catch {
        // Resposta que não é nossa (o proxy recusou, por exemplo): vale a frase geral.
      }
      if (codigo !== "ok" && codigo !== "parte") return falhou(codigo);
      // O número no fim faz a página recarregar mesmo no segundo envio seguido.
      window.location.assign(`/acompanhar/${encodeURIComponent(token)}?r=${codigo}&n=${Date.now()}#resposta`);
    };
    setErro(null);
    setProgresso(0);
    pedido.send(dados);
  }

  const vazio = escolhidos.length === 0;
  return (
    <form
      ref={formulario}
      className="ac-envio"
      action={`/r/a/${encodeURIComponent(token)}/documentos`}
      method="post"
      encType="multipart/form-data"
      onSubmit={enviar}
    >
      {tipo ? (
        <input type="hidden" name="tipo" value={tipo} />
      ) : (
        <label className="ac-campo">
          Que documento é?
          <select name="tipo" required defaultValue="" disabled={enviando}>
            <option value="" disabled>
              Escolha na lista
            </option>
            {tipos?.map((t) => (
              <option key={t.tipo} value={t.tipo}>
                {t.titulo}
              </option>
            ))}
          </select>
        </label>
      )}

      {!vazio && (
        <ul className="ac-escolhidos">
          {escolhidos.map((x, i) => (
            <li key={`${x.arquivo.name}-${x.arquivo.lastModified}-${i}`}>
              {x.foto ? (
                // eslint-disable-next-line @next/next/no-img-element -- miniatura local, antes de enviar
                <img src={x.foto} alt="" />
              ) : (
                <span className="ac-escolhido-icone">
                  <FileText size={20} aria-hidden />
                </span>
              )}
              <span className="ac-escolhido-nome">{x.arquivo.name}</span>
              {!enviando && (
                <button type="button" onClick={() => tirar(i)} aria-label={`Tirar ${x.arquivo.name}`}>
                  <X size={16} aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <input
        id={id}
        className="ac-arquivo"
        type="file"
        name="arquivo"
        accept="image/*,application/pdf"
        multiple
        disabled={enviando}
        aria-label={`Escolher foto ou PDF: ${rotulo}`}
        onChange={(e) => {
          somar(e.target.files);
          e.target.value = "";
        }}
      />

      {enviando ? (
        <div className="ac-progresso" role="status">
          <span>{progresso < 100 ? `Enviando… ${progresso}%` : "Guardando…"}</span>
          <span className="ac-barra">
            <span style={{ width: `${progresso}%` }} />
          </span>
        </div>
      ) : (
        <div className="ac-acoes">
          <label htmlFor={id} className={`ac-botao${vazio ? "" : " ac-botao-fraco"}`}>
            {vazio ? <Camera size={18} aria-hidden /> : <Plus size={18} aria-hidden />}
            {vazio ? "Tirar foto ou escolher" : "Mais uma página"}
          </label>
          {!vazio && (
            <button type="submit" className="ac-botao">
              <Send size={17} aria-hidden /> Enviar{escolhidos.length > 1 ? ` ${escolhidos.length} arquivos` : ""}
            </button>
          )}
          <noscript>
            <button type="submit" className="ac-botao">
              Enviar
            </button>
          </noscript>
        </div>
      )}

      {erro && (
        <p className="ac-erro" role="alert">
          {erro}
        </p>
      )}
    </form>
  );
}

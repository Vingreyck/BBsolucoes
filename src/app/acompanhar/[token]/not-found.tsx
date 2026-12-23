import { Unlink } from "lucide-react";

export default function LinkQueNaoVale() {
  return (
    <main className="ac">
      <section className="ac-cartao ac-aviso-cheio">
        <Unlink size={28} aria-hidden />
        <h1>Este link não vale mais</h1>
        <p>Ele pode ter sido trocado. Peça um novo a quem está cuidando do seu projeto.</p>
      </section>
    </main>
  );
}

"use server";

import { revalidatePath } from "next/cache";

import { exigirUsuario } from "@/auth/sessao";
import { marcarTodosLidos } from "@/avisos/avisos";

export async function marcarTudoComoLido(): Promise<void> {
  const usuario = await exigirUsuario();
  await marcarTodosLidos(usuario.id);
  revalidatePath("/avisos");
}

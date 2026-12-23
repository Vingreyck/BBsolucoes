import { relations, sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";

import { empresa, usuario } from "./cadastro";
import { ordemServico, projeto } from "./operacao";

/**
 * O aviso de uma pessoa: o que apareceu para ela fazer ou saber.
 *
 * É o que alimenta o sino do site e o push do celular. Uma linha por pessoa, e
 * não por acontecimento, porque "lido" é de cada um.
 *
 * A `chave` é o que impede repetir: a rotina do dia roda de hora em hora e
 * encontra o mesmo projeto parado todas as vezes, mas só a primeira vira aviso.
 */
export const aviso = pgTable(
  "aviso",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    empresaId: uuid("empresa_id")
      .notNull()
      .references(() => empresa.id, { onDelete: "cascade" }),
    /** Para quem é. */
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => usuario.id, { onDelete: "cascade" }),
    /** etapa | os | proposta | documento | estoque | coleta | prazo | resumo | acesso */
    tipo: varchar("tipo", { length: 40 }).notNull(),
    titulo: text("titulo").notNull(),
    texto: text("texto").notNull().default(""),
    /** Caminho dentro do site ("/projeto/…"): para onde o clique leva. */
    link: text("link"),
    projetoId: uuid("projeto_id").references(() => projeto.id, { onDelete: "cascade" }),
    ordemServicoId: uuid("ordem_servico_id").references(() => ordemServico.id, { onDelete: "cascade" }),
    chave: varchar("chave", { length: 160 }),
    /**
     * A partir de quando pode ir para o celular. Nulo = só o sino. A espera
     * curta junta o que acontece em seguida: o projeto que atravessa duas etapas
     * num clique avisa só da última.
     */
    pushApos: timestamp("push_apos", { withTimezone: true }),
    pushEm: timestamp("push_em", { withTimezone: true }),
    lidoEm: timestamp("lido_em", { withTimezone: true }),
    criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("aviso_chave_uq")
      .on(t.usuarioId, t.chave)
      .where(sql`${t.chave} is not null`),
    index("aviso_usuario_idx").on(t.usuarioId, t.criadoEm),
    index("aviso_nao_lido_idx")
      .on(t.usuarioId)
      .where(sql`${t.lidoEm} is null`),
    index("aviso_push_idx")
      .on(t.pushApos)
      .where(sql`${t.pushApos} is not null and ${t.pushEm} is null`),
    index("aviso_projeto_idx")
      .on(t.projetoId)
      .where(sql`${t.projetoId} is not null`),
    index("aviso_os_idx")
      .on(t.ordemServicoId)
      .where(sql`${t.ordemServicoId} is not null`),
  ],
);

export const avisoRelations = relations(aviso, ({ one }) => ({
  usuario: one(usuario, { fields: [aviso.usuarioId], references: [usuario.id] }),
}));

/**
 * O link com que o cliente acompanha o projeto dele (`/acompanhar/<token>`).
 *
 * Fica fora da tabela `projeto` de propósito: o token abre o andamento e recebe
 * documento, e não pode viajar em toda consulta de projeto nem parar numa tela
 * ou num log por acaso. Trocar o token faz o link antigo parar de abrir.
 */
export const portalProjeto = pgTable(
  "portal_projeto",
  {
    projetoId: uuid("projeto_id")
      .primaryKey()
      .references(() => projeto.id, { onDelete: "cascade" }),
    empresaId: uuid("empresa_id")
      .notNull()
      .references(() => empresa.id, { onDelete: "cascade" }),
    /** 192 bits aleatórios, como o link do relatório da OS. */
    token: varchar("token", { length: 64 }).notNull(),
    criadoPorId: uuid("criado_por").references(() => usuario.id, { onDelete: "set null" }),
    criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
    /** Quando a equipe mandou o link ao cliente pela última vez. */
    enviadoEm: timestamp("enviado_em", { withTimezone: true }),
    primeiraVisitaEm: timestamp("primeira_visita_em", { withTimezone: true }),
    ultimaVisitaEm: timestamp("ultima_visita_em", { withTimezone: true }),
    visitas: integer("visitas").notNull().default(0),
  },
  (t) => [uniqueIndex("portal_projeto_token_uq").on(t.token)],
);

export const portalProjetoRelations = relations(portalProjeto, ({ one }) => ({
  projeto: one(projeto, { fields: [portalProjeto.projetoId], references: [projeto.id] }),
}));

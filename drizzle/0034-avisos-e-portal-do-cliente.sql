-- Avisos por função, portal do cliente e travas que faltavam no banco (23/12/2026).
--
-- Aplicada pelo `npm run migrar` (ou ./scripts/deploy.sh). Pode rodar de novo.

-- ------------------------------------------------------------------ avisos
-- O sino do site e o push do celular: uma linha por pessoa.
CREATE TABLE IF NOT EXISTS "aviso" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "empresa_id" uuid NOT NULL REFERENCES "empresa"("id") ON DELETE CASCADE,
  "usuario_id" uuid NOT NULL REFERENCES "usuario"("id") ON DELETE CASCADE,
  "tipo" varchar(40) NOT NULL,
  "titulo" text NOT NULL,
  "texto" text NOT NULL DEFAULT '',
  -- Caminho dentro do site, para onde o clique leva.
  "link" text,
  "projeto_id" uuid REFERENCES "projeto"("id") ON DELETE CASCADE,
  "ordem_servico_id" uuid REFERENCES "ordem_servico"("id") ON DELETE CASCADE,
  -- O mesmo acontecimento não avisa a mesma pessoa duas vezes.
  "chave" varchar(160),
  -- A partir de quando pode ir para o celular; nulo = só o sino.
  "push_apos" timestamptz,
  "push_em" timestamptz,
  "lido_em" timestamptz,
  "criado_em" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "aviso_chave_uq" ON "aviso" ("usuario_id", "chave") WHERE "chave" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "aviso_usuario_idx" ON "aviso" ("usuario_id", "criado_em");
CREATE INDEX IF NOT EXISTS "aviso_nao_lido_idx" ON "aviso" ("usuario_id") WHERE "lido_em" IS NULL;
CREATE INDEX IF NOT EXISTS "aviso_push_idx" ON "aviso" ("push_apos") WHERE "push_apos" IS NOT NULL AND "push_em" IS NULL;
CREATE INDEX IF NOT EXISTS "aviso_projeto_idx" ON "aviso" ("projeto_id") WHERE "projeto_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "aviso_os_idx" ON "aviso" ("ordem_servico_id") WHERE "ordem_servico_id" IS NOT NULL;

-- -------------------------------------------------------- portal do cliente
-- O link com que o cliente acompanha o projeto e manda os documentos.
CREATE TABLE IF NOT EXISTS "portal_projeto" (
  "projeto_id" uuid PRIMARY KEY REFERENCES "projeto"("id") ON DELETE CASCADE,
  "empresa_id" uuid NOT NULL REFERENCES "empresa"("id") ON DELETE CASCADE,
  "token" varchar(64) NOT NULL,
  "criado_por" uuid REFERENCES "usuario"("id") ON DELETE SET NULL,
  "criado_em" timestamptz NOT NULL DEFAULT now(),
  "enviado_em" timestamptz,
  "primeira_visita_em" timestamptz,
  "ultima_visita_em" timestamptz,
  "visitas" integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS "portal_projeto_token_uq" ON "portal_projeto" ("token");

-- Documento que o próprio cliente mandou pelo portal: a equipe confere.
ALTER TABLE "documento" ADD COLUMN IF NOT EXISTS "enviado_pelo_cliente" boolean NOT NULL DEFAULT false;

-- ------------------------------------------------------------------ índices
-- Concluir e cancelar OS procuram o alerta pela OS; sem índice, liam a tabela toda.
CREATE INDEX IF NOT EXISTS "alerta_os_idx" ON "alerta" ("ordem_servico_id") WHERE "ordem_servico_id" IS NOT NULL;

-- O número da OS não pode repetir na empresa. O código sempre contou com esta
-- trava, mas o banco só tinha o índice comum. Se já houver repetido, avisa e não
-- cria: trocar o número de uma OS que o cliente conhece é decisão de gente.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "ordem_servico" GROUP BY "empresa_id", "numero" HAVING count(*) > 1) THEN
    RAISE WARNING 'Há OS com número repetido, e a trava do número não foi criada. Acerte os números e rode de novo o trecho "os_numero_uq" da 0034.';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS "os_numero_uq" ON "ordem_servico" ("empresa_id", "numero");
    DROP INDEX IF EXISTS "os_numero_idx";
  END IF;
END $$;

-- Uma visita de volta por OS: dois cliques no botão abriam duas.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "ordem_servico"
    WHERE "os_origem_id" IS NOT NULL AND "descricao" LIKE 'Visita de volta%'
    GROUP BY "os_origem_id" HAVING count(*) > 1
  ) THEN
    RAISE WARNING 'Há OS com duas visitas de volta, e a trava "os_visita_volta_uq" não foi criada.';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS "os_visita_volta_uq" ON "ordem_servico" ("os_origem_id")
      WHERE "os_origem_id" IS NOT NULL AND "descricao" LIKE 'Visita de volta%';
  END IF;
END $$;

-- ------------------------------------------- alertas repetidos dos portais
-- Cada coleta gravava mais um alerta do mesmo inversor, e nenhum se fechava.
-- Fica um por problema: o começo da última sequência sem folga de 36 h, que é
-- desde quando o portal vem dizendo a mesma coisa. O que virou OS não é tocado.
WITH "marcado" AS (
  SELECT "id", "usina_id", "tipo", "codigo_fabricante", "aberto_em", "ordem_servico_id",
         -- "3 alarmes" e "4 alarmes" são o mesmo aviso da usina.
         CASE WHEN "codigo_fabricante" = 'solis-alarme-usina' OR "codigo_fabricante" LIKE 'huawei-%' THEN '' ELSE "mensagem" END AS "texto"
  FROM "alerta"
  WHERE "status" <> 'resolvido'
    AND ("codigo_fabricante" LIKE 'solis-%' OR "codigo_fabricante" LIKE 'foxess-%' OR "codigo_fabricante" LIKE 'huawei-%')
), "com_corte" AS (
  SELECT *, CASE WHEN "aberto_em" - lag("aberto_em") OVER (
              PARTITION BY "usina_id", "tipo", "codigo_fabricante", "texto" ORDER BY "aberto_em"
            ) > interval '36 hours' THEN 1 ELSE 0 END AS "corte"
  FROM "marcado"
), "sequencia" AS (
  SELECT *, sum("corte") OVER (
              PARTITION BY "usina_id", "tipo", "codigo_fabricante", "texto" ORDER BY "aberto_em"
            ) AS "volta"
  FROM "com_corte"
), "fica" AS (
  SELECT DISTINCT ON ("usina_id", "tipo", "codigo_fabricante", "texto") "id"
  FROM "sequencia"
  ORDER BY "usina_id", "tipo", "codigo_fabricante", "texto",
           ("ordem_servico_id" IS NOT NULL) DESC, "volta" DESC, "aberto_em"
)
UPDATE "alerta" SET "status" = 'resolvido', "resolvido_em" = now()
WHERE "id" IN (SELECT "id" FROM "marcado")
  AND "id" NOT IN (SELECT "id" FROM "fica")
  AND "ordem_servico_id" IS NULL;

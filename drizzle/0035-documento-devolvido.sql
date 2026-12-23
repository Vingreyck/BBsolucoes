-- Documento devolvido ao cliente (23/12/2026).
--
-- A foto que chegou tremida, cortada ou sem a assinatura volta para o cliente
-- com o motivo, e ele manda outra pelo link de acompanhamento. O arquivo antigo
-- continua na pasta e no dossiê: só deixa de contar como entregue.
--
-- Aplicada pelo `npm run migrar` (ou ./scripts/deploy.sh). Pode rodar de novo.

ALTER TYPE "status_documento" ADD VALUE IF NOT EXISTS 'devolvido';
ALTER TYPE "acao_documento" ADD VALUE IF NOT EXISTS 'devolveu';

ALTER TABLE "documento" ADD COLUMN IF NOT EXISTS "devolvido_motivo" text;
ALTER TABLE "documento" ADD COLUMN IF NOT EXISTS "devolvido_em" timestamptz;

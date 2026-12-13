# Importaciones (fase 6)

CSV de prueba ficticio (sin datos personales reales): `docs/fixtures/ops-import-uat-sample.csv`.

Incluye canal pendiente de identificar, paquete con dos experiencias, dos reservas regulares de la misma salida, una actividad histórica y una de proveedor exclusivo. La columna `Notas` de Diego contiene una fórmula literal para comprobar que no se evalúa.

## Migración 014 (duplicados con canal pendiente)

Índice único parcial `(external_code, customer_id)` donde `channel_id IS NULL`. Complementa el advisory lock transaccional: el índice de canal identificado no cubre `NULL`. No reescribe reservas con canal. Aplicada en Neon development. **No** aplicar en production hasta el go-live. Las bases `ops_test_*` locales sí la aplican.

## Migración 013 (no aplicada sin autorización)

`backend/ops/migrations/013_optional_channel.sql` vuelve `ops.reservations.channel_id` nullable. Es necesaria para persistir «Pendiente de identificar» sin inventar un canal de catálogo (`web`, `whatsapp`, `other`, `pending`). Los registros existentes con canal identificado no se tocan. El índice único `(channel_id, external_code)` sigue valiendo solo cuando hay canal; varias reservas pendientes pueden compartir referencia hasta clasificarlas.

Aplicada en Neon **development** (autorizada). **No** aplicar en production hasta el go-live acordado.

## Pruebas de integración PostgreSQL

No usar `DATABASE_URL` de UAT, development ni production. Hace falta PostgreSQL local v13+ y:

```text
OPS_TEST_DATABASE_URL=postgresql://USER@127.0.0.1:5432/postgres?sslmode=disable
```

El helper crea una base temporal `ops_test_*` y la elimina al terminar.

```sh
cd backend
OPS_TEST_DATABASE_URL='postgresql://USER@127.0.0.1:5432/postgres?sslmode=disable' \
  node --test --test-concurrency=1 ops/import-integration.test.mjs
```

Sin esa variable, el archivo se omite. No es validación real de PostgreSQL.

Pruebas unitarias de importación (sin PostgreSQL):

```sh
cd backend
node --test ops/import-commit.test.mjs ops/import-csv.test.mjs ops/import-text.test.mjs ops/import-preview-analysis.test.mjs ops/pending-channel.test.mjs
```

# Operaciones — cimientos (fase 0)

Módulo independiente del checkout y de Plexo/Handy. Esquema `ops` en Neon PostgreSQL. **No hay datos personales reales en development ni testing.**

Zona horaria de negocio: `America/Montevideo`. En la base: `TIMESTAMPTZ` (UTC).

## Entornos

| Entorno | Rama Neon recomendada | Credenciales | Datos |
|---|---|---|---|
| development | `development` | `backend/.env` local | Solo fakes |
| testing | `testing` | CI / `.env.testing` | Solo fakes |
| production | `production` (root) | Render env vars | Reales, cuando el módulo esté aprobado |

Nunca clonar la rama `production` hacia development/testing si ya contiene clientes. Neon copia filas al ramificar: si hace falta un dataset, crear una rama vacía o anonimizada, no un fork de producción.

## Variables de entorno (solo backend)

```
DATABASE_URL=           # pooled (app, host *-pooler)
DATABASE_URL_MIGRATE=   # direct / unpooled (DDL)
OPS_DB_POOL_MAX=5
```

- SSL: `sslmode=require` en la URL. El pool usa `rejectUnauthorized: true`.
- No definir estas variables en el frontend ni en Netlify.
- Un valor distinto por entorno. No reutilizar la URL de production en la laptop.

Render (cuando se despliegue, **no en esta fase**): las mismas claves en el servicio de pagos existente. El proceso Express sigue sirviendo `/api/payments/*` igual; `/api/ops/*` es adicional. Sin `DATABASE_URL` el backend de **pagos arranca igual**; `/api/ops/health` responde `db: "unconfigured"`.

## Migraciones

Archivos versionados: `backend/ops/migrations/NNN_nombre.sql`.

```bash
cd backend
npm run ops:migrate
```

Usa `DATABASE_URL_MIGRATE` si existe; si no, `DATABASE_URL`. Idempotentes vía `ops.schema_migrations`.

## Catálogo operativo de production

`npm run ops:seed-catalog` (dry-run) inserta las 38 experiencias de `PUBLIC_ACTIVITY_CATALOG` si el slug no existe. No toca filas existentes, no crea usuarios, guías, proveedores, clientes ni reservas, no copia development y no incluye alojamientos. `--apply` escribe. Neon exige `OPS_PROD_CATALOG=1`, `OPS_PRODUCTION_HOST` igual al hostname de la URL y `NODE_ENV=production`. El hostname de development (`floral-firefly`) está denegado.

Probar solo con PostgreSQL local aislado (`OPS_TEST_DATABASE_URL`) vía `ops/seed-prod-catalog.test.mjs`. No ejecutar `ops:seed-dev`, `ops:seed-reservations` ni `seed-dev-partners.mjs` en production: requieren `OPS_DEV_SEED=1` y `OPS_INVITE_MOCK=1` y abortan si `NODE_ENV=production` o si la URL coincide con `OPS_PRODUCTION_HOST`.

## Bootstrap del administrador real

Tras migrar 001–014 en production, con `ops.users` vacío:

```bash
NODE_ENV=production OPS_BOOTSTRAP_PROD=1 OPS_INVITE_MOCK=0 \
  OPS_BOOTSTRAP_EMAIL='correo-real' OPS_BOOTSTRAP_PASSWORD='…' \
  DATABASE_URL='…ops_app pooled…' \
  npm run ops:bootstrap
```

No aplica migraciones en production (eso es `ops:migrate` con `DATABASE_URL_MIGRATE`). Rechaza correos `@sacramentoshop.test` y `@example.test`.

## Roles de privilegio mínimo

Script manual (no es migración): `backend/ops/sql/least-privilege-roles.sql`. Crear `ops_migrate` y `ops_app` en la consola Neon y ejecutarlo como owner. Render usa solo la URL pooled de `ops_app`.

## Conexiones

- App: URL **pooled** de Neon (PgBouncer). Pool pequeño (máx. 5) por el plan Free.
- Migraciones: URL **directa**. Evita errores de DDL en el pooler.
- Nunca loguear la URL completa; `redactConnectionString` oculta usuario y password.

## Backups (plan Free)

Neon Free: restore instantáneo **6 horas** y **1 snapshot** manual. No alcanza como DR.

1. Snapshot Neon antes de migraciones riesgosas (el único del plan: rotar con criterio).
2. Dump semanal cifrado, fuera de git:

```bash
pg_dump "$DATABASE_URL_MIGRATE" --schema=ops --no-owner --format=custom -f ops-$(date -u +%Y%m%d).dump
gpg --symmetric --cipher-algo AES256 ops-YYYYMMDD.dump
```

Guardar el `.gpg` en un Drive privado. No commitear dumps.

### Restauración

1. Crear una rama Neon **nueva** (no overwrite ciego de production).
2. `gpg --decrypt` el archivo.
3. `pg_restore --schema=ops` contra `DATABASE_URL_MIGRATE` de esa rama.
4. Verificar conteos **sin** exportar PII a logs (`SELECT count(*) FROM ops.reservations`).
5. Solo entonces apuntar un entorno no público a esa URL.

Automatizar dumps diarios (cron local o GitHub Action con secreto) queda para más adelante; no requiere un servicio pago si el runner ya existe. No configurar Actions en esta fase.

## Monitoreo del plan Free

En la consola Neon, revisar cada semana:

- Storage &lt; 1 GB/proyecto
- CU-hours del mes (100). Scale-to-zero a los 5 min; el primer query puede tardar.
- Egress &lt; 5 GB/proyecto
- Ramas ≤ 10

Si se agota compute, el proyecto se suspende hasta el ciclo siguiente; los datos no se borran. No contratar Launch/Scale sin aprobación.

## Auth

Implementada en fase 1: ver `docs/operations-auth.md`. Cookie httpOnly host-only vía proxy limitado Netlify (`/api/ops/*`, `/api/payments/admin/*`). JWT de pagos en dual-run (`OPS_LEGACY_JWT_LOGIN`). No cargar clientes reales todavía.

## Portal de guías

Tablas `ops.users`, `guides.user_id`, `departure_assignments.assignment_status` (default `proposed`), `guide_settlements` y `notifications` están listas. El login de guía y el panel de espera existen en fase 1; el portal operativo se implementa después.

## Endpoints actuales

| Método | Ruta | Auth | Notas |
|---|---|---|---|
| GET | `/api/ops/health` | No | `{ ok, db, timezone }` sin secretos |
| GET | `/api/ops/ready` | No | 503 si hay URL y el ping falla |

No hay CRUD de reservas todavía.

## Resultados de la fase 0 (10–11 dic 2026)

Rama: `feature/operations-foundation`. Sin merge ni deploy. Migraciones aplicadas **solo** en Neon development (`001_init`, idempotente al repetir). 22 tablas en schema `ops`.

- `backend/.env` se carga con `loadBackendEnv()` desde la ruta del archivo `backend/load-env.js`, tanto si el proceso arranca en la raíz del repo como en `backend/`.
- `backend/.env` está en `.gitignore` y se elimina del índice de Git; el archivo local se conserva. El historial antiguo de `.env` no contenía `DATABASE_URL` ni tokens de Handy con valor.
- Endpoints públicos de ops: `{ ok, module, db, timezone, pii }`. `db` es `unconfigured` | `configured` | `connected` | `error`. Sin hosts, usuarios ni URLs.
- Autenticación de pagos y `admin.js` sin cambios. Auth D (proxy + cookie) pendiente de aprobación aparte **antes** de PII reales.
- Playwright de pagos: interceptores mock, sin cobros reales. Chromium se instala con `npx playwright install chromium` en el entorno de desarrollo.

Pendiente fuera de esta fase: CRUD de reservas, rate limit del login de pagos, portal de guías, migraciones en testing/production, Render/Netlify.

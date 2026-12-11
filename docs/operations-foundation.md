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

## Auth (aún no habilitada para PII)

Estrategia D (proxy Netlify `/api/*` + cookie httpOnly) está **aprobada en concepto** y **no implementada**. El login de pagos, `admin.js` y el JWT en `localStorage` no se modificaron. No cargar clientes reales hasta esa fase.

## Portal de guías

Tablas `ops.users`, `guides.user_id`, `departure_assignments.assignment_status` (default `proposed`), `guide_settlements` y `notifications` están listas. No hay UI ni login de guía en esta fase.

## Endpoints actuales

| Método | Ruta | Auth | Notas |
|---|---|---|---|
| GET | `/api/ops/health` | No | `{ ok, db, timezone }` sin secretos |
| GET | `/api/ops/ready` | No | 503 si hay URL y el ping falla |

No hay CRUD de reservas todavía.

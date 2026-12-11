# Operaciones — motor de reservas (fase 2)

Rama: `feature/ops-reservations` (parte de `13986de` en `feature/ops-auth`). **No merge ni deploy.** Solo Neon **development**. Sin datos reales.

Los pendientes de seguridad e infraestructura de fase 1 (`docs/operations-auth.md`) siguen siendo **obligatorios antes de producción**.

## Alcance

Alta, consulta, edición y cancelación lógica de reservas. Salidas compartidas, privadas y de proveedor. No hay importaciones masivas ni portal de guías. No se toca Plexo, Handy, checkout ni webhooks.

## Migración

`backend/ops/migrations/004_reservations_ops.sql` — no modifica los archivos 001–003. Agrega nombre/país de cliente, pax adultos/menores, rango tentativo, recogida, precios unitarios, descuentos, cobrado, versión optimista, estado de asignación y `completed` en reserva.

Código interno: `SA-YY-NNNNN` (`ops.reservation_public_code_seq`).

## Estados (independientes)

- Reserva: `draft` → `pending_confirmation` / `confirmed` / `cancelled`; `confirmed` → `completed` / `no_show` / `cancelled`.
- Pago: `unpaid` / `deposit` / `paid` / `invoiced` / `refunded`. Pagada **no** implica confirmada ni asignada.
- Asignación: `unassigned` / `pending` / `assigned` / `in_progress` / `completed`.

Transiciones validadas en backend. Cancelación = status + `cancelled_at`, sin `DELETE`.

## Importes

`NUMERIC(12,2)`. `NULL` = desconocido; `0` = cero. Sin sumar USD+UYU. Costos de proveedor de una salida compartida se exponen una sola vez (`providerCostsOnce`), no se copian a cada reserva.

## Autorización

admin/operations: gestión. finance: lectura + campos financieros. guide: 403. CSRF y sesión de fase 1.

## Seed ficticio

```bash
cd backend
npm run ops:migrate
npm run ops:seed-dev
npm run ops:seed-reservations
```

## Pruebas ejecutadas (cierre de fase 2)

| Suite | Resultado |
|---|---|
| `cd backend && npm run ops:test` | 56 pass / 0 fail (incluye alta incompleta, duplicado 409, guía 403, finance sin cancelar ni campos operativos, cancelación lógica, reprogramación de un ítem, sobrecupo concurrente con `FOR UPDATE`, versión optimista, reasignación con pérdida de acceso del guía anterior, privacidad financiera del portal de guía, catálogo público, avisos, regresión de auth fase 1) |
| Playwright Chromium `tests/ops-reservations.spec.js` + `tests/admin-ops-foundation.spec.js` | 7 pass |
| QA local `http://127.0.0.1:4173/Home/admin.html` + API `:8787` | Listado paginado, búsqueda por cliente ficticio, ficha SA-26-00002 (Walking Tour web pagada y asignada), filtros rápidos, Nueva reserva |

`ops:test` corre con `--test-concurrency=1` para no cruzar el rate-limit de login de fase 1 con las sesiones de reservas.

## Pendientes (siguen siendo obligatorios antes de producción)

Ver `docs/operations-auth.md`: least privilege Neon, rewrite Netlify, IPs de proxy, cookies Secure, invitaciones reales, JWT legacy, CSP, backups. No hay merge ni deploy en esta fase.

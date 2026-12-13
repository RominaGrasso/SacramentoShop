# Operaciones — autenticación (fase 1)

Rama: `feature/ops-auth`. **No merge ni deploy de producción.** Migrar solo Neon **development**.

Cierra la autenticación operativa sobre los cimientos de `docs/operations-foundation.md`. No implementa el motor de reservas ni el portal de guías.

## Modelo

- Identificador de sesión opaco (`crypto.randomBytes`, base64url). En PostgreSQL se guarda **solo SHA-256**.
- CSRF por sesión (otro secreto aleatorio, también hasheado). El valor viaja en cookie no-HttpOnly `sacramento_ops_csrf` y en el header `X-CSRF-Token`.
- Contraseñas: argon2id. Invitaciones: token de reset hasheado; **nunca** se envía ni se guarda la contraseña en claro.
- Tokens de sesión **no** van a `localStorage` ni `sessionStorage`.
- Nombre y apellido en `ops.users.first_name` / `last_name` (migración `003_user_names.sql`, sin alterar `001` ni `002`). `display_name` se mantiene como concatenación.
- Usuario vinculado a `ops.guides`: el nombre visible sale del perfil de guía (`guides.display_name`). Editar nombre/apellido desde el Admin actualiza ese perfil, no duplica una ficha paralela.

## Cookies

| | Desarrollo local (`http://127.0.0.1` / `localhost`) | Producción (`https://sacraadventures.com`) |
|---|---|---|
| Nombre sesión | `sacramento_ops_sid` | igual |
| HttpOnly | sí | sí |
| Secure | no (`OPS_COOKIE_SECURE=0` implícito) | sí (`NODE_ENV=production` o `OPS_COOKIE_SECURE=1`) |
| SameSite | Lax | Lax |
| Domain | **omitido** (host-only) | **omitido** |
| Path | `/` | `/` |
| Idle | 60 min (`last_seen_at`) | igual |
| Máximo | 24 h (`max_expires_at` / `created_at`) | igual |

En local, servir el admin y el API con **el mismo hostname** (`localhost` o `127.0.0.1`, no mezclar). Puertos distintos siguen siendo same-site para Lax; CORS va con `credentials: true`.

En producción, Netlify hace rewrite 200 solo de `/api/ops/*` y `/api/payments/admin/*` hacia Render. El checkout, webhooks y `/api/payments/resolve` **no** se proxifican.

## Renovación y revocación

- Tras ~10 min de actividad se rotan el id de sesión y el CSRF (el hash anterior deja de valer).
- Se revocan **todas** las sesiones del usuario al desactivar la cuenta, cambiar contraseña o cambiar rol/permisos. Cambiar solo el nombre no revoca sesiones.

## Rate limiting

Tabla `ops.auth_attempts` (persiste si Render duerme). Ventana 15 min: 20 fallos por IP, 8 por email. HTTP 429 temporal; **no hay bloqueo permanente**.

## IP detrás de Netlify / Render

- `trust proxy` = `OPS_TRUST_PROXY_HOPS` (default 1, el load balancer de Render).
- Un header de cliente (`OPS_CLIENT_IP_HEADER`, p. ej. `x-nf-client-connection-ip`) **solo** se usa si `req.ip` coincide con `OPS_TRUSTED_PROXY_IPS` (IP o CIDR). Sin esa lista, el header se ignora.

## CSRF y Origin

Mutaciones: Origin debe estar en `ALLOWED_ORIGINS` (o `http://localhost` / `127.0.0.1` en dev). GET no exige CSRF; POST/PATCH/DELETE sí, atado al hash de la sesión.

## Eventos

`ops.security_events.metadata` descarta claves que parezcan password, token, cookie, session, csrf o hash.

## Roles

Etiqueta en UI (español) | Valor persistido | Admin de usuarios | Pagos `/api/payments/admin/*`
---|---|---|---
Administrador | `admin` | sí | sí
Operaciones | `operations` | sí (no crear/editar admin) | sí
Finanzas | `finance` | no | sí
Guía | `guide` | no | 403; `/api/ops/auth/*` y `GET /api/ops/guide/me`

No se puede dejar el sistema sin un administrador activo (409).

JWT legacy de pagos (`ADMIN_USERNAME` + Bearer) sigue activo si `OPS_LEGACY_JWT_LOGIN` no es `0`. El UI nuevo no lo usa. Las APIs `/api/ops/*` **no** aceptan ese JWT.

## UI Admin

- Estilos exclusivos: `Home/admin.css` (Montserrat, celeste `#66a6e6`, activo de menú `#2f67a3`). No importa `Styles/styles.css`.
- Logo oficial `Assets/images/sacramento-logo-new.svg` (~262 px de ancho en desktop; el SVG tiene ~3 % de margen transparente en el `viewBox`).
- Encabezado: nombre completo + rol en español. Dashboard y portal de guías: «¡Hola, {primer nombre}!».
- Sin «API base» en pantalla. Sin botón flotante de WhatsApp en Admin ni en el portal de guías.
- Filtros de Pagos: inputs/selects de 40 px.
- Gestión de usuarios: nombre, apellido, invitación, vínculo a perfil de guía.

## Bootstrap (development, usuarios ficticios)

```bash
cd backend
npm run ops:migrate
npm run ops:seed-dev
```

Usa `OPS_BOOTSTRAP_*` y `OPS_GUIDE_*` en `backend/.env` (**gitignored**). `npm run ops:bootstrap` solo crea el primer admin si la tabla está vacía. Invitaciones: `OPS_INVITE_MOCK=1` por defecto fuera de production; `OPS_RETURN_RESET_URL=1` solo en development.

## Endpoints

| Método | Ruta | Auth |
|---|---|---|
| POST | `/api/ops/auth/login` | Origin |
| GET | `/api/ops/auth/me` | cookie |
| POST | `/api/ops/auth/logout` | cookie + CSRF |
| POST | `/api/ops/auth/forgot` | Origin; respuesta genérica |
| POST | `/api/ops/auth/reset` | token de un uso |
| POST | `/api/ops/auth/change-password` | sesión |
| GET/POST/PATCH | `/api/ops/users` | admin u operations |
| GET | `/api/ops/guide/me` | guía autenticado |
| GET | `/api/ops/guide/:guideId` | guía: solo el propio perfil |

Mensaje de login fallido (siempre el mismo): `Credenciales inválidas.`

## Pruebas ejecutadas (cierre de fase 1)

No se volvió a correr toda la suite del sitio. Resultados de esta fase:

| Suite | Resultado |
|---|---|
| `cd backend && npm run ops:test` | 34 pass / 0 fail (login, CSRF, Origin, idle, último admin, JWT no vale en `/api/ops`, aislamiento de guía, rate-limit, nombres/roles, migraciones 001–003) |
| Playwright `tests/ops-auth.spec.js` Chromium, Firefox, WebKit | 9 pass (markup cookie, sin JWT en storage, login usable en 390 px, logo, `admin.css`, sin «API base», set-password `noindex`) |
| QA visual local (`http://127.0.0.1:4173/Home/admin.html` + API `:8787`) | Login admin/guía ficticios, saludo, usuarios, menú activo, responsive, filtros de Pagos 40 px |

Estos pendientes **siguen siendo requisitos obligatorios antes de producción** (también con el motor de reservas de fase 2).

## Pendientes de seguridad e infraestructura (antes de producción)

- Aplicar least privilege en Neon: usuario de app con `SELECT/INSERT/UPDATE` en `ops`, **sin** `DELETE` masivo ni DDL. Usuario de migraciones aparte. Los `GRANT` **no** se aplicaron (mismo owner en development).
- Probar el rewrite 200 de Netlify en un deploy no productivo (cookies first-party).
- Definir `OPS_TRUSTED_PROXY_IPS` y, si aplica, `OPS_CLIENT_IP_HEADER` antes de confiar en IP de Netlify.
- `OPS_COOKIE_SECURE=1` / `NODE_ENV=production`; `OPS_RETURN_RESET_URL` y `OPS_INVITE_MOCK` desactivados; envío real de invitaciones (Resend) con plantilla.
- Apagar o acotar `OPS_LEGACY_JWT_LOGIN` cuando el Admin ya no necesite el JWT de pagos.
- Headers de seguridad adicionales (CSP del Admin), rotación de secretos `ADMIN_JWT_SECRET`, y backups según `operations-foundation.md` (Neon Free no es DR).
- No ramificar Neon production hacia development. Sin datos personales reales hasta que el módulo esté aprobado.

## Least privilege (script manual)

Usuario de app (`DATABASE_URL` pooled): `CONNECT` + `USAGE` en schema `ops` + `SELECT, INSERT, UPDATE` en tablas de ops. `DELETE` solo en `guide_availability`, `guide_activities`, `provider_activities`, `guide_capabilities` y `auth_attempts`. Usuario de migraciones (`DATABASE_URL_MIGRATE`): DDL. SQL: `backend/ops/sql/least-privilege-roles.sql`. No forma parte de `ops:migrate`.

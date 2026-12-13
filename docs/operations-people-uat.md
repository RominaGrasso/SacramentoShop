# Fase 4 — ajustes de UAT de Guías y Proveedores

Admin local: `http://127.0.0.1:4173/Home/admin.html`. API: `http://127.0.0.1:8787`. Usar el mismo host en ambos puertos para conservar la sesión.

## Datos y migración

- `011_people_uat.sql` agrega dirección y observaciones opcionales, logos PNG/JPEG privados de hasta 512 KB (y hasta 2048 × 2048 px) en PostgreSQL, y distingue una participación complementaria del vínculo principal de una reserva. Conserva los logos del catálogo. La migración solo reclasifica vínculos existentes con evidencia en el historial; conserva los legados sin evidencia concluyente.
- El listado consulta las mismas salidas, reservas y asignaciones que Agenda. Agrupa por salida, excluye pasajeros de reservas canceladas cuando hay reservas activas y ofrece cada reserva del grupo para abrirla en el modal original. Los indicadores describen todas las salidas asignadas; los filtros solo cambian la lista. Fechas y horas: Montevideo.
- Solo Administrador y Operaciones acceden a las fichas y al detalle administrativo. `GET /api/ops/guide/activities` devuelve el mismo resumen operativo para el guía autenticado, sin referencias administrativas de reservas ni importes. La ruta previa de asignaciones del guía mantiene su contrato.
- Las tarifas activas se versionan por responsable y experiencia. Las nuevas o editadas admiten USD/UYU, por persona o fijas por servicio. Las tarifas anteriores con un formato legado se conservan hasta que se sustituyan. Los importes por persona se guardan en la reserva; los honorarios fijos del guía se guardan una vez por salida y asignación. Estas tarifas no son el precio de venta. No se implementan cuentas por pagar ni liquidaciones en esta fase.

## Restricción obligatoria para fase 5 — privacidad del cliente

El portal del guía y cualquier futura notificación o exportación destinada a ese rol deben usar exclusivamente las proyecciones explícitas del backend para Guía. Nunca pueden incluir teléfono ni correo electrónico del cliente, canales comerciales, precios de venta, costos, honorarios, pagos, rentabilidad u otros campos financieros internos. No se permite reutilizar directamente el DTO administrativo de reservas o Agenda.

La información permitida se limita a nombre y apellido del cliente, experiencia, fecha, hora, pasajeros, idioma, lugar de inicio, estado operativo, avisos e instrucciones de cobro asignadas al propio guía. Esta restricción debe aplicarse en la API aunque la interfaz no renderice los campos. El administrador conserva el acceso a los datos de contacto.

## Inventario y propuesta de limpieza (Neon development)

El inventario encontró 77 guías y 37 proveedores, 23 de ellos protegidos por catálogo o logo. Se identificaron 69 guías y 9 proveedores con evidencia de fixtures: cuentas hermanas con el mismo identificador de ejecución y ventana de creación, o cruces de salida/asignación con una experiencia y un usuario de la misma corrida de `auth.test.mjs` o `reservations.test.mjs`. No se clasifican por nombre solamente.

La propuesta de eliminación inmediata incluye **10 guías ficticios sin cuenta, asignaciones, salidas, reservas, tarifas ni otras dependencias**. Se dejan fuera **59 guías** y **9 proveedores** identificados como fixtures pero con vínculos o bloqueos: entre los guías retenidos hay 14 cuentas vinculadas, 53 referencias a salidas/asignaciones y 76 referencias a reservas; entre los proveedores, 9 referencias a salidas y 9 a reservas. Las cifras de referencias son sumas por perfil, no conteos globales de reservas únicas. No se proponen bajas de proveedores ni cambios a las reservas, usuarios, datos semilla de UAT o colaboradores del catálogo.

UUID de la propuesta inicial (pendiente de aprobación):

```text
283158d3-32f4-4870-b25d-a35323a5575e
30403db2-ff43-4ecb-8916-1c9b5ff9fc9c
39aa2606-3faa-4ee6-b867-0a47c3d003e3
531667a1-869c-468a-a27e-c7100d0504cb
7c1f82a7-ba3a-47de-833d-5d814a1a0b84
90a1a3b3-29bc-46bd-8bdd-cf9963b1975c
cab34016-9941-4fa6-a932-fd0fe48ee009
dca07024-1f7d-4de1-853c-0963ab783d54
de6b30f0-bd1a-472a-823c-1fa25c5ff883
ff50edb5-0f98-4a79-ac68-797e054be2d2
```

1. Confirmar en Neon el hostname de development y exportarlo como `OPS_DEVELOPMENT_HOST`. El script compara ese valor contra la configuración local y comprueba los marcadores de datos de UAT. Ejecutar `node backend/ops/audit-dev-people.mjs` para generar un informe de solo lectura con UUID, evidencia y dependencias.
2. Revisar la sección `proposed` con Operaciones y aprobar explícitamente los UUID. La sección `retained` no forma parte de esta baja; requiere un plan separado si se decide retirar sus datos relacionados.
3. Solo tras la aprobación y con la lista exacta: `node backend/ops/audit-dev-people.mjs --apply=UUID,UUID`. Se vuelve a cruzar la evidencia y se revisan las dependencias en una transacción antes de borrar, sin cascada. Si algún perfil ya no es elegible, se revierte todo. Los perfiles ya eliminados se omiten al repetir la misma orden.
4. Volver a ejecutar el informe. No se ejecutó el modo `--apply` como parte de esta entrega.

## Verificación focalizada

La prueba de integración requiere PostgreSQL local v13+ y `OPS_TEST_DATABASE_URL` apuntando a `/postgres?sslmode=disable` por loopback, con permisos para crear bases temporales. Cada archivo crea una base nueva y la elimina al terminar; no se usa el `DATABASE_URL` de UAT. Sin esa variable, la integración se omite.

```sh
cd backend
node --test --test-concurrency=1 --test-name-pattern='phase 4 UAT' ops/reservations.test.mjs
```

La prueba de UI intercepta la API y no escribe en ninguna base. Con el frontend local activo, ejecutar desde la raíz:

```sh
PLAYWRIGHT_BASE_URL=http://127.0.0.1:4173 npx playwright test tests/ops-people.spec.js --project=chromium --workers=1 --reporter=list
```

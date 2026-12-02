# ExecPlan 0022 — Groups V1

- Estado del 2 de diciembre de 2026. Recorrido vertical implementado y Quality hospedado aprobado sobre la revisión funcional.
- Fecha: 2026-12-01.
- Base: `origin/main` en `a97255b120fcc70492dbd772e9dff02a5545557f`. Worktree de desarrollo en `codex/stabilized-main`.
- La aprobación cubre el backend y el recorrido vertical de Groups. Quality hospedado comprobará conjuntamente el backend y la interfaz.

## Objetivo

Permitir que la administración registre grupos institucionales y gestione sus integrantes desde el padrón. Cada incorporación queda registrada como una ocurrencia con inicio y fin. Un grupo archivado conserva su ficha y sus membresías en lectura.

## Estado inicial y contratos vigentes

- [ADR 0011](../adr/0011-defer-future-schema.md) difirió Groups hasta definir reglas, cardinalidades y autoridad. En la base de este plan, el mapa de contextos identificaba Volunteer Groups como futuro. La visión de producto exige recorridos verticales con los datos indispensables. [Mapa de contextos](../architecture/context-map.md) · [Visión del producto](../product/vision.md)
- [Volunteers V1](0003-volunteer-registry-v1.md) posee registros institucionales actuales e históricos. `volunteers` identifica por UUID y carece de estado, elegibilidad por periodo o vínculo con Auth, accounts y profiles. Nombre, correo y teléfono pueden coincidir entre registros legítimos. [Diccionario de datos](../data/data-dictionary.md#volunteers)
- [Identity](0002-account-lifecycle.md) resuelve actor, cuenta activa y permisos efectivos. El alcance de coordinator corresponde a cuentas e invitaciones de origen propio. El alcance de project manager corresponde al proyecto exacto. [Roles y permisos](../product/roles-and-permissions.md)
- [Project Volunteer Assignments](0004-project-volunteer-assignments-v1.md) es el precedente de ocurrencias históricas y bloqueo de cierre. Su edición descriptiva posterior al cierre pertenece a Projects. Groups archivados quedan íntegramente en solo lectura por la regla aprobada para este incremento.
- [Tasks V1](0021-project-tasks-v1.md) aporta los patrones de revisión optimista, cursor con lookahead, recuperación de conflictos y confirmación terminal. La base incluye su merge y [Quality posterior al merge](https://github.com/grovergonzalez8/Sistema-Voluntariado/actions/runs/46722377073).

## Alcance

Listar, buscar, crear y editar grupos. Consultar detalle y membresías activas o finalizadas, incorporar por ID del padrón, finalizar la ocurrencia exacta y archivar un grupo sin membresías activas. Las operaciones y consultas quedan reservadas a administrator con permisos explícitos. Cada mutación efectiva escribe un evento de auditoría en la misma transacción.

Fuera de V1 quedan jerarquías, subgrupos, líderes, scopes propios, asignaciones masivas o automáticas a proyectos, mensajería, calendarios, autoservicio y eliminación física. La pertenencia a un grupo carece de efectos sobre autoridad, cuentas, invitaciones, elegibilidad y asignaciones de Projects. El archivo es terminal.

## Decisiones funcionales aprobadas

| Decisión            | Regla aprobada                                                                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Identidad del grupo | Se permiten nombres repetidos entre activos y archivados. El UUID identifica al grupo.                                                                                         |
| Elegibilidad        | Cualquier Volunteer existente puede incorporarse si carece de una membresía activa en ese grupo. Puede pertenecer a varios grupos a la vez.                                    |
| Archivo e historial | El archivo es terminal y deja la ficha y el historial en lectura. Requiere finalizar previamente todas las membresías activas. Cada reincorporación abre una ocurrencia nueva. |
| Contexto            | `groups` posee sus grupos y las ocurrencias de membresía dentro del monolito.                                                                                                  |

## Modelo de dominio y frontera arquitectónica

`groups` es un contexto propio del monolito. Groups posee el grupo, su ciclo de vida y la membresía. Volunteers conserva nombre, contacto y edición del registro institucional. Integrar Groups en Volunteers acoplaría el catálogo y los invariantes del grupo al flujo del padrón. La dependencia de datos se limita al `volunteer_id` y a una proyección mínima de nombre para consulta y selección. Infraestructura resuelve esa relación. Identity autentica y autoriza mediante los mecanismos vigentes y Projects conserva sus asignaciones independientes. El nuevo contexto reutiliza los límites y APIs públicas del monolito. [Límites de módulos](../architecture/module-boundaries.md)

- **`VolunteerGroup`** posee UUID, nombre y descripción, estado `active | archived`, revisión y fechas. Nace activo. Un activo puede editarse o archivarse. Archivar exige cero ocurrencias abiertas. Un archivado conserva contenido, estado, revisión y relaciones en modo lectura. El nombre es una etiqueta, mientras el UUID es la identidad estable.
- **`GroupMembership`** es una ocurrencia con ID propio. Pertenece exactamente a un Group y referencia exactamente a un Volunteer. Cada Group y cada Volunteer puede acumular cero o más ocurrencias. La pareja Group–Volunteer admite como máximo una ocurrencia activa a la vez. La misma persona puede pertenecer simultáneamente a grupos distintos.
- Una ocurrencia nace activa con `endedAt = null`. Solo puede recibir una fecha de fin una vez. La finalización identifica la dupla `groupId + membershipId`, nunca busca por `volunteerId` para decidir qué fila cerrar. Una reincorporación usa otro UUID. Ni el archivo ni un fin afectan otros grupos o Projects.
- El histórico registra identidades y fechas de vínculo. La etiqueta visible usa el nombre vigente del padrón al consultar. Guardar instantáneas de nombres exigiría una necesidad institucional específica y una revisión de datos.
- Normalizar espacios ECMAScript de nombres y descripción con trim y colapso, como Tasks. El nombre admite de 1 a 120 puntos de código y la descripción hasta 1.000, con vacío canónico `null`. Preservar mayúsculas y acentos. SQL y TypeScript deben coincidir en normalización, validación Unicode y conteo.

## Esquema implementado

La migración 0016 agrega las dos tablas vacías y registra sus permisos. Las instalaciones inicializadas desde cero reciben los grants al sembrar el rol administrador. [Migración 0016](../../supabase/migrations/202612010016_volunteer_groups.sql) · [Seed local](../../supabase/seed.sql)

| Tabla                                | Campos y restricciones                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `public.volunteer_groups`            | UUID de servidor, nombre obligatorio, descripción opcional, estado `active` o `archived`, revisión positiva y fechas de servidor. Nace activo con revisión 1. El archivo fija `archived_at` al mismo instante que `updated_at`. Identidad y fecha de alta inmutables.                                                                                                      |
| `public.volunteer_group_memberships` | `id uuid` PK generado, `group_id uuid` y `volunteer_id uuid` obligatorios, FK al grupo y al padrón con `ON DELETE RESTRICT`. `started_at timestamptz` de servidor y `ended_at timestamptz` nullable con CHECK `ended_at IS NULL OR ended_at >= started_at`. Identidades e inicio inmutables. El único cambio posterior admite `ended_at` de `null` a un valor de servidor. |

- Crear un índice único parcial `(group_id, volunteer_id) WHERE ended_at IS NULL` para unicidad y consulta del guard de archivo. Indexar las ocurrencias por `(group_id, started_at DESC, id)` y `(volunteer_id)` para listado y referencias de FK. Indexar grupos por `(created_at DESC, id)`. Medir los planes representativos antes de añadir índices de búsqueda o extensiones.
- La edición solo cambia los campos descriptivos. La revisión del grupo se incrementa una vez por edición efectiva o archivo. Una edición canónicamente idéntica con revisión vigente devuelve la fila sin cambio ni evento. Las operaciones de membresía dejan intacta esa revisión. El guard de archivo siempre consulta la membresía real bajo lock.
- Proteger la transición terminal, el contenido de grupos archivados, las ocurrencias finalizadas y la prohibición de DELETE mediante guards de escritura. Las RPC adquieren los locks antes del DML. Los guards de filas hijas comprueban condiciones dentro del protocolo de escritura sin adquirir locks de ancestros.
- Usar `timestamptz` y capturar `clock_timestamp()` después de adquirir los locks. Limitar la fecha de fin como mínimo al inicio de la ocurrencia y las fechas de actualización y archivo como mínimo a la última actualización del grupo, para conservar sus CHECK ante ajustes del reloj. Las escrituras aceptan valores funcionales, IDs de recursos y la revisión esperada cuando corresponda.

### Autoridad, RLS y auditoría

Registrar `group.read` para consultas y `group.manage` para altas, edición, gestión de membresías y archivo. Conceder ambas capacidades explícitamente solo a administrator por el catálogo actual. Toda operación deriva al actor de `auth.uid()` y exige rol `administrator`, cuenta activa y permiso efectivo antes de revelar existencia. La cuenta del miembro no participa en la autorización. La UI consume capacidades para habilitar navegación y controles. PostgreSQL decide cada operación.

Activar RLS en las dos tablas sin policies permisivas. Revocar acceso de tabla para `PUBLIC`, `anon`, `authenticated` y `service_role`. Verificar los grants predeterminados y efectivos de Supabase en estas tablas. Conceder ejecución de las RPC públicas solo a `authenticated`, con `SECURITY DEFINER`, `search_path = ''` y objetos cualificados. Revocar ejecución directa de helpers y funciones de triggers a roles de API y `PUBLIC`. Comprobar también que `service_role` carezca de grants sobre las RPC de Groups. El cliente usa su sesión normal.

Usar triggers `AFTER INSERT OR UPDATE` para escribir una fila en `audit_logs` por mutación efectiva con actor del JWT, identificador técnico de la entidad, campos cambiados y estados técnicos cuando proceda. Acciones previstas `volunteer_group.created`, `volunteer_group.updated`, `volunteer_group.archived`, `volunteer_group_membership.started` y `volunteer_group_membership.ended`. Los tipos de entidad correspondientes son `volunteer_group` y `volunteer_group_membership`. La ocurrencia permanece disponible para relacionar el evento con el grupo. Usar `metadata = {}` bajo el CHECK vigente. Excluir nombres, descripción, contacto y payloads. El derecho de lectura de auditoría sigue siendo `audit.read`. Una falla de auditoría revierte la mutación. 0016 reutiliza el CHECK de 0015.

### Contratos RPC

| RPC                                 | Capacidad      | Contrato                                                                                                                                                                           |
| ----------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_volunteer_groups`             | `group.read`   | Búsqueda opcional por nombre, filtro `active` o `archived` y cursor. Proyecta ID, nombre, estado y fechas.                                                                         |
| `get_volunteer_group`               | `group.read`   | Grupo exacto con proyección de ficha, descripción y revisión. Devuelve grupos archivados.                                                                                          |
| `create_volunteer_group`            | `group.manage` | Nombre y descripción editables. Devuelve la fila canónica con defaults de servidor.                                                                                                |
| `update_volunteer_group`            | `group.manage` | Grupo exacto, revisión esperada, nombre y descripción. Requiere grupo activo y devuelve la ficha vigente tras el cambio.                                                           |
| `archive_volunteer_group`           | `group.manage` | Grupo exacto y revisión esperada. Requiere estado activo y cero membresías activas. Devuelve ficha de archivo.                                                                     |
| `list_volunteer_group_memberships`  | `group.read`   | Grupo exacto, filtro opcional `active` o `ended` y cursor. Proyecta ID de ocurrencia, grupo, `volunteer_id`, nombre vigente e intervalos. Sirve al histórico de grupos archivados. |
| `search_volunteer_group_candidates` | `group.manage` | Grupo activo, búsqueda por nombre no vacía y límite acotado. Excluye quienes ya tienen ocurrencia activa en ese grupo. Proyecta únicamente ID y nombre del padrón.                 |
| `add_volunteer_group_member`        | `group.manage` | Grupo activo y UUID institucional existente. Inserta y devuelve la nueva ocurrencia junto a su proyección mínima.                                                                  |
| `end_volunteer_group_membership`    | `group.manage` | Grupo activo e ID exacto de ocurrencia activa en ese grupo. Devuelve la fila finalizada.                                                                                           |

El listado de grupos usa `created_at DESC, id ASC`. El de membresías usa `started_at DESC, id ASC`. Aplicar filtros antes de paginar y devolver hasta `limit + 1`, con default 50 y máximo 100. El adaptador recorta y toma el último ID visible como cursor si hay otra página. Resolver el cursor por ID y anclarlo en la fecha inmutable, con validación independiente del filtro. Un cursor de membresía debe pertenecer al grupo solicitado. Una fila renombrada, archivada o finalizada sigue siendo un ancla válida. Al cambiar grupo o filtros, el cliente vuelve a la primera página. La búsqueda normaliza espacios y admite hasta 120 puntos de código. Compara por subcadena literal sin distinción de mayúsculas y preserva las diferencias de acentos. Los caracteres `%`, `_` y la barra inversa se tratan como texto. Candidatos ordena por nombre e ID, usa límite por defecto 20 y máximo 50, y devuelve hasta `limit + 1` filas. El adaptador recorta y señala cuándo conviene acotar la búsqueda.

Las mutaciones de ficha devuelven la fila canónica. Las de membresía devuelven `id` de ocurrencia, `group_id`, `volunteer_id`, `volunteer_name`, `started_at` y `ended_at`. Las consultas usan un snapshot compartido para autoridad, filtros y datos.

Las RPC devuelven códigos estables y seguros. Usar `42501 permission_denied` para falta de autoridad, `P0002` para grupo, voluntario u ocurrencia inexistente o fuera de la tupla solicitada, y `22023` para entrada, cursor o revisión mal formados. Usar `23514` con causas distinguibles para `group_revision_conflict`, `group_archived`, `group_has_active_memberships` y `group_membership_already_ended`. Usar `23505 group_membership_already_active` para el duplicado de la pareja activa. Validar autoridad antes de consultar entidades. En edición y archivo, comparar la revisión válida una vez bloqueado el grupo y antes de resolver conflicto de estado, no-op o impedimento. Tratar errores desconocidos con mensaje general, sin reflejar valores SQL.

## Concurrencia

Las mutaciones transcurren en una sola transacción bajo el aislamiento habitual `READ COMMITTED`. Bloquear primero la cuenta activa del actor con `FOR SHARE` y revalidar el permiso efectivo después de adquirir el lock. Seguir el precedente de [autoridad transaccional de Projects](../../supabase/migrations/202609020008_project_authorization_hardening.sql) y el [orden de administración de cuentas](0015-account-administration-lock-order.md), con un helper de Groups limitado a su responsabilidad.

- **Crear** bloquea autoridad e inserta. **Editar y archivar** bloquean autoridad → Group `FOR UPDATE` → comprobaciones → DML. El predicado de miembros activos del archivo se evalúa después de adquirir el lock del grupo.
- **Incorporar** bloquea autoridad → Group `FOR UPDATE` → Volunteer `FOR KEY SHARE`, revalida estado y elegibilidad y luego inserta. El lock del padrón estabiliza la referencia y permite las ediciones descriptivas vigentes. **Finalizar** bloquea autoridad → Group `FOR UPDATE` → ocurrencia exacta `FOR UPDATE`. Los comandos por grupo carecen de locks sobre Projects, otros grupos o el catálogo de roles.
- Comprobar actor, permisos y recursos dentro de la transacción. Los caminos de cuenta o rol vigentes serializan sobre la cuenta. Si la revocación gana, la mutación se deniega tras esperar. Si la mutación adquiere antes la autoridad, puede confirmar y la revocación gobierna las operaciones siguientes.
- No reintentar automáticamente una mutación cuyo resultado HTTP sea incierto. Releer el grupo y la lista afectada antes de habilitar otro intento explícito. Las escrituras conocidas como rechazadas carecen de eventos y mantienen la revisión.

| Carrera                                                | Resultado esperado                                                                                                                      |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Incorporación doble a la misma pareja                  | Una nueva ocurrencia y un evento. El otro intento devuelve conflicto. El mismo Volunteer en otro grupo puede tener otro vínculo activo. |
| Incorporación contra archivo                           | Si se incorpora primero, el archivo falla por membresía activa. Si archiva primero, el alta falla por grupo archivado.                  |
| Fin de la última membresía contra archivo              | Si el fin confirma primero, el archivo puede confirmar. Si archivar comprueba primero, falla y puede reintentarse tras el fin.          |
| Dos fines o fin antiguo contra reincorporación         | Un solo fin por ocurrencia. El intento tardío nunca modifica la nueva ocurrencia.                                                       |
| Edición contra edición o archivo con la misma revisión | Solo gana una mutación efectiva. La otra recibe conflicto de revisión. Una edición sin cambios no consume revisión.                     |
| Suspensión o retiro de rol contra mutación             | Ambos órdenes respetan el lock de cuenta y el permiso vigente al ejecutar.                                                              |

## Contratos TypeScript e interfaz

- `apps/web/src/modules/groups/domain` define `VolunteerGroup`, `GroupMembership`, estados, entradas, validación pura y transiciones. Los IDs y proyecciones mínimas se declaran localmente siguiendo Projects. Evitar importaciones de internos de Volunteers o Identity.
- `groups/application` expone `GroupManagementService` y el puerto `GroupManagementGateway`, con `Result` del shared-kernel. Definir comandos de creación, edición, archivo, incorporación y fin, `GroupVersion` con revisión esperada, referencias exactas y páginas tipadas. La validación de entradas pertenece a aplicación y dominio. El servicio no depende de React, navegador, SQL ni Supabase.
- `groups/infrastructure` implementa el adaptador Supabase. Actualiza `Database` con los contratos RPC, valida en runtime con Zod siguiendo Tasks, convierte al modelo local y aplica un mapeo cerrado de errores. Compone el servicio en `app/composition` y expone lo necesario a través de `groups/index.ts`. Reutilizar los guards, componentes, recursos i18n y patrón de navegación existentes. Vincular selectores con etiquetas explícitas para mantener su nombre accesible independiente de las opciones. No introducir un repositorio, formulario o motor de scopes genérico.
- `groups/presentation` propone listado, alta, detalle y edición bajo `/app/admin/groups`, con integrantes dentro del detalle. El menú y la ruta de consulta usan `group.read`. Alta, edición y controles de mutación usan `group.manage`. Los demás roles reciben denegación en acceso directo.
- El listado conserva búsqueda por nombre, filtro por estado y paginación con estados de carga, vacío y error. Ante nombres repetidos muestra estado y fecha de alta, con enlace al detalle por UUID. El detalle presenta ficha, miembros activos e histórico filtrable, con inicio y fin de cada ocurrencia.
- En grupo activo, buscar candidatos por nombre y seleccionar por ID. Si hay homónimos, mostrar el ID del registro y ofrecer, bajo el permiso vigente del padrón, acceso a su ficha administrativa para comprobar la identidad sin copiar datos de contacto. Finalizar la ocurrencia y archivar requieren confirmación. Si el guard de archivo detecta membresías activas, mostrar el impedimento del servidor y permitir ir al filtro de activas. En archivados se retiran los controles de escritura.
- Aplicar el aislamiento de [AUD-001](0012-activity-editor-state-isolation.md), [AUD-003](0013-repeated-list-search-loading.md) y [AUD-004](0014-resource-identity-state-isolation.md). Usar clave de formulario por actor, versión de autoridad y grupo, guard de envío en curso e invalidación de respuestas tardías por identidad y consulta. Una búsqueda repetida debe concluir y un conflicto de revisión debe permitir releer la ficha conservando el borrador separado. Si la recarga confirma que otro actor archivó el grupo, el borrador pasa a solo lectura y puede descartarse. Ante pérdida de autoridad, invalidar estado sensible y revalidar acceso por los mecanismos existentes.

## Pruebas y criterios de aceptación

| Suite                   | Evidencia requerida                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pgTAP                   | Defaults, límites Unicode, canonicalización, política de nombres, FK, una activa por pareja y pertenencia simultánea en distintos grupos. Reincorporación con otro ID, fin cruzado rechazado, revisiones/no-op, grupo archivado en lectura, guard de archivo y prohibición de DELETE. Probar búsquedas literales, filtros antes del límite, empates de fechas y cursores válidos aunque el ancla haya cambiado de estado. Matriz administrator activo, coordinator, manager, volunteer, cuenta inactiva y anon, RLS, ACL de tablas, RPC y helpers. Auditoría efectiva sin PII, cero eventos al rechazar y rollback conjunto si falla auditoría. |
| Concurrencia PostgreSQL | Ejecutar ambos órdenes de las carreras de la matriz aplicables con conexiones separadas y barreras comprobables mediante `pg_blocking_pids`. Validar respuestas, SQLSTATE, estado final, invariantes y eventos. Limpiar sesiones y fixtures exactos, incluidos eventos por el tipo de entidad correcto.                                                                                                                                                                                                                                                                                                                                         |
| Vitest                  | Validación y paridad de normalización, casos de uso, revisión y tuplas correctas, proyecciones mínimas, payloads y errores. Interfaz de búsqueda repetida, aislamiento al navegar y cambiar autoridad, confirmaciones, impedimento de archivo, conservación del borrador y controles de solo lectura.                                                                                                                                                                                                                                                                                                                                           |
| MSW                     | Simular las RPC en el límite HTTP, con argumentos, cursores y filas mínimas. Cubrir límite exacto y fila adicional en listados y candidatos, homónimos por UUID y lectura del cursor de la última fila visible. Rechazar datos mal formados o de otro grupo, mapear errores y verificar que no se consulta tabla directa ni se devuelve contacto.                                                                                                                                                                                                                                                                                               |
| Playwright              | Un recorrido representativo de administración con fixtures sintéticos propios y persistencia real. Crear y buscar, editar, incorporar, bloquear archivo, finalizar, reincorporar, finalizar, archivar y comprobar histórico tras recarga. Verificar denegación a un rol sin permiso en ruta directa. Dejar la matriz exhaustiva y las carreras a pgTAP, el harness y Vitest.                                                                                                                                                                                                                                                                    |

La entrega se acepta cuando el recorrido administrativo funciona con UUID de padrón y ocurrencias persistentes, las reglas de integridad y autoridad sobreviven llamadas RPC directas y carreras reales, la lectura de grupos archivados conserva el histórico, y los recorridos de Volunteers, Identity y Projects mantienen su cobertura. Quality debe confirmar el orden actual de los gates y la limpieza de los recursos de prueba.

## Fases, evidencias y riesgos

| Fase                | Entrega y gate                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Diseño           | Confirmar base y numeración, documentar reglas y revisiones de solo lectura. Resolver las tres decisiones funcionales y obtener aprobación antes de escribir código.                                                                                                                                                                                                                            |
| 1. PostgreSQL       | Migración, permisos, RPC, guards, auditoría y pruebas. Confirmar que la numeración siga libre. En instancia descartable autorizada, ejecutar `corepack pnpm db:reset`, `corepack pnpm exec supabase db lint --local --level warning` y `corepack pnpm db:test`. Versionar un arnés de concurrencia de Groups con un script raíz del contexto. Ejecutarlo después de pgTAP.                      |
| 2. Aplicación y UI  | Contratos, adaptador, composición, navegación y recorrido. Ejecutar Vitest y MSW focalizados, `lint:boundaries` y typecheck. Actualizar al implementar el mapa, permisos, diccionario y documentación funcional afectados.                                                                                                                                                                      |
| 3. Quality y cierre | Ejecutar `verify` sin caché y `test:e2e` canónico con Node 22.18.0 y pnpm 11.9.0. Integrar el gate de concurrencia Groups en Quality después de pgTAP y antes del reset previo a E2E. Extender la prueba canónica de orden y conservar los gates de aislamiento y teardown. Documentar resultados sin publicar evidencias privadas y revisar el diff antes de cualquier integración autorizada. |

- **Identidad y privacidad.** El nombre o la descripción de un grupo puede contener texto institucional sensible. Limitar lecturas, proyecciones y auditoría. El padrón sigue siendo la fuente de nombres y los permisos de Groups carecen de efectos en otros contextos.
- **Integridad.** La unicidad parcial se apoya en el orden común de bloqueo del grupo. Los guards y la auditoría requieren prueba real. Un cambio futuro en el lifecycle del padrón debe revisar estas referencias antes de alterar o eliminar registros.
- **Continuidad.** Mantener AUD-007 y AUD-008 como pendientes registrados en [ExecPlan 0021](0021-project-tasks-v1.md#alcance-y-exclusiones), y TD-012 en el [registro de deuda](../governance/technical-debt.md). Conservar pgTAP antes de concurrencia.
- **Despliegue.** El `ACCESS EXCLUSIVE` sobre `audit_logs` de la migración 0015 permanece como riesgo pendiente de la ventana de despliegue y del volumen/contención reales. Probar Groups sobre una base descartable y conservar la evaluación previa. [Evidencia de bloqueo de 0015](0021-project-tasks-v1.md#bloqueo-de-auditoría-y-clasificación)

## Progreso

- [x] Verificar `origin/main`, HEAD local y que 0022 esté libre.
- [x] Redactar el diseño con base en contratos vigentes.
- [x] Contrastar decisiones de dominio, límites, seguridad SQL y cobertura con revisiones de solo lectura.
- [x] Aprobar las decisiones funcionales y el diseño.
- [x] Implementar 0016, pgTAP, el arnés de concurrencia y su gate en Quality.
- [x] Ejecutar el gate canónico de Supabase local en un runner descartable autorizado.
- [x] Implementar aplicación, adaptador, interfaz y pruebas Vitest, MSW y Playwright.

## Descubrimientos y decisiones de diseño

- El padrón carece de estado y mantiene legitimidad de registros con datos visibles coincidentes. La elegibilidad y la identidad por UUID deben tratarse explícitamente.
- Los patrones de Projects permiten reutilizar guard, proyección y UX con contratos propios. El archivo integral de Groups difiere de la edición descriptiva permitida después del cierre de Project.
- El histórico corresponde a la ocurrencia de una relación. La alta posterior y el fin de una ocurrencia previa permanecen independientes, incluso para la misma pareja.

## Auditoría y coste de actualización

Los CHECK sobre acción y tipo de entidad de 0001 validan formato. Los cinco eventos y los dos tipos de Groups cumplen sus expresiones. El CHECK de metadata de 0015 deriva las demás entidades a `audit_metadata_is_safe`, que acepta `{}`. Agregar estos eventos mediante los triggers de Groups evita el `ALTER TABLE`, la revalidación histórica y el `ACCESS EXCLUSIVE` sobre `audit_logs`. Al ejecutar 0016 con la transacción abierta en una base ya sembrada, `pg_locks` mostró cero locks sobre `audit_logs` para el proceso de migración. Los siete registros de `pg_constraint` conservaron OID, definición y estado de validación. El riesgo de la primera aplicación de 0015 sigue registrado en el ExecPlan 0021.

## Validación PostgreSQL y Quality

Quality arranca su Supabase aislado y verifica sus bindings antes de resetear. Luego ejecuta pgTAP, la concurrencia de Projects y la de Groups antes del reset previo a E2E. La prueba de orden del workflow cubre esa secuencia y el teardown existente. El arnés comprueba bloqueos con `pg_blocking_pids`, valida SQLSTATE y estado final y retira las sesiones y fixtures que creó. [Quality](../../.github/workflows/quality.yml) · [pgTAP](../../supabase/tests/0016_volunteer_groups.test.sql) · [Concurrencia](../../scripts/volunteer-groups-concurrency.test.mjs)

Para reproducir el gate canónico, usar un runner descartable con el stack Supabase local ya iniciado y los bindings verificados según Quality. Confirmar que el proyecto local sea `sistema-voluntariado` antes del reset. Ejecutar desde la raíz en este orden.

```bash
node --version                             # v22.18.0
corepack pnpm --version                    # 11.9.0
corepack pnpm db:reset
corepack pnpm exec supabase db lint --local --level warning
corepack pnpm db:test
corepack pnpm groups:test:concurrency
```

Para un ensayo sin Docker, preparar un clúster PostgreSQL 17 descartable con `psql`, una base UTF-8 de nombre `groups_v1_validation`, un locale Unicode y escucha exclusivamente en `127.0.0.1`. Cargar los roles API, grants predeterminados, esquema Auth y extensiones, aplicar en orden las migraciones y el seed local y ejecutar las suites SQL con pgTAP. Para el arnés, ejecutar `GROUPS_TEST_PG_PORT=<puerto-local> corepack pnpm groups:test:concurrency` desde un shell POSIX, o asignar `$env:GROUPS_TEST_PG_PORT` en PowerShell. El valor predeterminado del arnés usa el contenedor local del proyecto, que debe estar en ejecución. El modo nativo valida PostgreSQL, RLS, permisos y carreras. El arranque real de Supabase, su lint y los recorridos HTTP y E2E se cubren en el gate canónico.

## Resultado del backend

- PostgreSQL 17.7 descartable con locale ICU, roles API y esquema Auth mínimo. Se aplicaron las 16 migraciones y el seed local desde cero. En una segunda base sembrada hasta 0015 también se aplicó 0016 y se comprobó que concediera los dos permisos al administrador existente.
- pgTAP 1.3.4 ejecutó 808 aserciones en 12 archivos, 94 de Groups. El ensayo nativo cargó las funciones oficiales de pgTAP como SQL en `extensions` y omitió solo el `CREATE EXTENSION` de cada copia temporal. Se ejecutaron las aserciones versionadas y ninguna falló.
- `corepack pnpm groups:test:concurrency` pasó 15 de 15 carreras sobre conexiones PostgreSQL reales. Los dos órdenes de suspensión y revocación se probaron con las RPC vigentes de Identity. El parser local aceptó las 33 sentencias de 0016 y sus 15 cuerpos PL/pgSQL.
- `corepack pnpm verify` terminó con código 0 con Node.js 22.18.0, pnpm 11.9.0 y caché de Turbo desactivada. También pasaron las 33 pruebas de Edge Functions y las 4 de bindings. El reset, lint Supabase y E2E canónicos quedan pendientes de un runner autorizado con Docker.

Se conservan AUD-007, AUD-008 y TD-012.

## Resultado del recorrido vertical

`groups` valida entradas y consume las nueve RPC mediante un adaptador Supabase tipado. El listado, alta y detalle viven bajo `/app/admin/groups`. La edición se realiza en el detalle. El router usa los permisos efectivos de la cuenta y aísla la vista por actor, versión de autoridad y UUID de grupo. Los datos, estados y borradores pertenecen a esa vista.

La revisión vigente se adopta de forma explícita tras un conflicto. La aplicación conserva el borrador y bloquea el siguiente envío hasta revisar una lectura actual. Si el grupo se archivó, el borrador queda en lectura y se puede descartar. Ante una respuesta incierta de edición, archivo o membresía, se releen la ficha y las listas de membresías. La creación incierta conserva el borrador y permite revisar el listado en otra pestaña. El nombre del borrador se introduce en el campo de búsqueda de esa pestaña. La UI exige una acción explícita para iniciar otro intento.

Quality ya aplica las 16 migraciones y el seed al iniciar el job, ejecuta pgTAP y carreras, valida bindings y prepara el reset previo al Playwright canónico. El spec de Groups entra por el patrón de descubrimiento existente. El teardown sigue a cargo del orquestador y de Quality. [Playwright](../../apps/web/tests/e2e/volunteer-groups.spec.ts) · [Quality](../../.github/workflows/quality.yml)

- `corepack pnpm --filter @sistema-voluntariado/web test:unit groups-pages` pasó seis pruebas de búsquedas repetidas, filtros, aislamiento, revisión y respuestas inciertas.
- `corepack pnpm --filter @sistema-voluntariado/web test:integration supabase-group-management-gateway` pasó cinco pruebas MSW de payloads, cursores, proyecciones, validación Unicode y errores de las nueve RPC.
- `corepack pnpm test:functions` pasó 33 pruebas y `node --test scripts/check-quality-bindings.test.mjs` pasó cuatro.
- `TURBO_FORCE=true corepack pnpm verify` terminó con código 0 en Node.js 22.18.0 y pnpm 11.9.0. Pasaron lint de límites y los cuatro probes de arquitectura, typecheck, 476 pruebas unitarias web, 28 de integración web y el build.
- Los dos recorridos Playwright versionados quedan pendientes de ejecución con Supabase real en Quality hospedado.

La fase local quedó lista para Quality hospedado. La evidencia del runner se registra a continuación.

## Primera ejecución hospedada

La base vigente era `a97255b120fcc70492dbd772e9dff02a5545557f`. El PR borrador #13 ejecutó Quality sobre `d6762d490785b31d0919ccf03210bdf14cc28243`. Pasaron el reset con las 16 migraciones, DB lint, 808 aserciones pgTAP, 62 carreras de Projects, 15 de Groups, el contrato de Auth y las pruebas de Edge Functions. Playwright aprobó 28 de 29 casos. [PR borrador #13](https://github.com/grovergonzalez8/Sistema-Voluntariado/pull/13) · [Quality inicial](https://github.com/grovergonzalez8/Sistema-Voluntariado/actions/runs/46806036640)

El recorrido de edición concurrente agotó su espera al buscar la etiqueta exacta «Descripción» en un campo prellenado. Chromium reprodujo cero coincidencias cuando el control estaba anidado en la etiqueta y una coincidencia al separar ambos elementos y asociarlos por `htmlFor` e ID. La prueba focal comprueba la etiqueta con el valor prellenado y Playwright conserva la búsqueda exacta. El teardown de Supabase terminó correctamente también en el intento fallido.

La primera corrección se detuvo en ESLint por un encadenamiento opcional redundante en la regresión. La aserción compara ahora la lista completa de etiquetas asociadas con la única etiqueta esperada. El lint focal y las seis pruebas de Groups pasaron antes del siguiente push. [Quality de la primera corrección](https://github.com/grovergonzalez8/Sistema-Voluntariado/actions/runs/46807613369)

## Quality hospedado y preparación del merge

El PR borrador #13 integra el backend en `4e8366f`, el frontend en `d6762d4` y las correcciones en `b17d706` y `75a40fc`. Quality concluyó con éxito sobre `75a40fca2ec03803eeb108611dc5799241af34aa` contra la base `a97255b120fcc70492dbd772e9dff02a5545557f`. [PR borrador #13](https://github.com/grovergonzalez8/Sistema-Voluntariado/pull/13) · [Quality de la revisión funcional](https://github.com/grovergonzalez8/Sistema-Voluntariado/actions/runs/46807870526)

| Gate                        | Resultado observado                                                                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Herramientas y dependencias | Node.js 22.18.0, pnpm 11.9.0 e instalación con lockfile congelado.                                                                                           |
| `pnpm verify`               | Formato, lint, límites, cuatro probes de arquitectura, typecheck y build. 476 pruebas unitarias web, 28 de integración web, 33 de orquestación y 12 de SMTP. |
| Aislamiento y reset inicial | 4/4 pruebas de bindings y arranque aislado. Se aplicaron las 16 migraciones y el seed.                                                                       |
| DB lint y pgTAP             | Sin errores de esquema que reportar. 808/808 aserciones en 12 archivos.                                                                                      |
| Concurrencia                | Projects 62/62 y Groups 15/15. Se ejecutaron después de pgTAP.                                                                                               |
| Auth y Edge Functions       | Contrato Auth 1/1, concurrencia de invitaciones 8/8 y handler Edge 33/33. El segundo reset y la comprobación de bindings precedieron a Playwright.           |
| Playwright                  | 29/29 con Supabase real. Pasaron los 27 recorridos existentes y los dos de Groups.                                                                           |
| Readiness y teardown        | Readiness de Edge Runtime, ausencia de contenedores Edge del proyecto tras E2E y limpieza final del stack confirmadas.                                       |

El recorrido real verificó los grupos homónimos por UUID, las pertenencias simultáneas, la reincorporación, las dos ocurrencias históricas tras recargar, el impedimento de archivo, la ficha archivada en solo lectura y la denegación por enlace directo. El segundo caso confirmó que un conflicto conserva el borrador hasta adoptar explícitamente la revisión vigente. La revisión publicable confirmó que las nueve RPC conservan sus contratos, la auditoría excluye valores personales y los cambios de aplicación respetan los límites de Groups. La evidencia publicada se limita a resultados agregados y enlaces al runner.

**GO técnico para merge.** Se preservan AUD-007, AUD-008 y TD-012. El éxito confirma el teardown normal de Edge Runtime. El arranque parcial de AUD-008 y el riesgo de bloqueo de la primera aplicación de 0015 siguen registrados en sus planes.

# ExecPlan 0021 — Project Tasks V1

- Estado: diseño aprobado el 2026-11-29. Fase A verificada en PostgreSQL 17.11. Integración frontend implementada en una sola fase. Quality hospedado aprobado en el PR borrador 12.
- Fecha: 2026-11-29.
- Base de integración: `main` en `7c21e84201a39805928d63de7b93ea68220e8db2`. Rama de entrega: `feature/project-tasks-v1`.

## Objetivo

Permitir que administrator y project_manager con scope vigente gestionen trabajo operativo desde el detalle de un proyecto. Las tareas pendientes de resolución impiden cerrar el proyecto. Las tareas abiertas con responsable impiden finalizar la ocurrencia exacta de su asignación. Resolver, reasignar o desasignar una tarea libera ese impedimento sin borrar su historia.

## Estado inicial y contratos vigentes

- [ADR 0011](../adr/0011-defer-future-schema.md) difiere Tasks hasta contar con reglas suficientes y un ExecPlan propio. Projects ya posee las entidades relacionadas y sus [límites de módulo](../architecture/module-boundaries.md).
- [Projects y Volunteer Assignments](0004-project-volunteer-assignments-v1.md) preservan histórico. Project pasa de `active` a `closed` sin reapertura. Se permiten correcciones de nombre y descripción tras el cierre. Una Volunteer Assignment es una ocurrencia histórica, activa si `ended_at IS NULL`. Una asignación posterior del mismo Volunteer tiene otro ID.
- [Scope de project manager](0005-project-manager-contextual-scope-v1.md) es una Project Manager Assignment distinta. La autorización contextual combina cuenta activa, rol, permiso y scope activo del proyecto exacto. El cierre sigue reservado a la capacidad global `project.manage`.
- [Activities](0006-project-activities-v1.md) terminan desde `scheduled` y bloquean el cierre mientras están programadas. [Participation](0007-activity-participation-v1.md) bloquea finalizar la Volunteer Assignment si hay participación vigente en una Activity programada. [Attendance](0011-activity-attendance-v1.md) pertenece a la Participation histórica, se corrige con control optimista en Activity completada de Project activo y no depende de una Assignment vigente. Tasks no modifica esos ciclos ni crea vínculos con Activity, Participation o Attendance.
- Los contratos se complementan con el [diccionario](../data/data-dictionary.md), [modelo de amenazas](../security/threat-model.md), [roles y permisos](../product/roles-and-permissions.md) y [orden de bloqueos](../architecture/runtime-view.md).

## Alcance y exclusiones

Crear, listar y editar tareas operativas, cambiar su estado, gestionar su responsable opcional y consultar su histórico con filtros. Integrar los impedimentos con los dos flujos existentes de cierre y finalización.

Quedan fuera subtareas, comentarios, adjuntos, recurrencia, notificaciones, dependencias, Kanban avanzado, autoservicio, borrado y reapertura de tareas, y nuevos permisos o contextos de trabajo. AUD-007 y AUD-008 siguen pendientes de estabilización. Este incremento no interviene en sus recursos ni amplía su investigación.

## Modelo e invariantes propuestos

- `ProjectTask` pertenece a un solo Project. El título normalizado es obligatorio, de 1 a 120 caracteres. La descripción normalizada admite hasta 1.000 caracteres y el vacío se guarda como `null`. Alinear SQL y TypeScript en normalización y conteo Unicode con casos compartidos de prueba. Se permiten títulos repetidos.
- Prioridad `low | normal | high`, con `normal` por defecto. Fecha límite opcional como día civil `YYYY-MM-DD` sin hora, inclusive. Una tarea abierta vence cuando `dueOn < hoy` en `America/La_Paz`. Una fecha pasada es válida. La marca de vencida solo aparece en tareas abiertas con fecha límite. La prioridad y el vencimiento carecen de efectos sobre las transiciones.
- Responsable opcional por ID de `ProjectVolunteerAssignment`. Una tarea abierta con responsable requiere una Assignment activa del mismo Project. Cambiar el responsable o usar `null` se realiza mediante edición. Una tarea terminal conserva el último vínculo, incluso después de finalizar la Assignment. Una nueva ocurrencia del mismo Volunteer no lo sustituye.
- Las tareas nacen `pending`. Los estados abiertos `pending` e `in_progress` admiten edición en Project activo. En estado terminal se conservan contenido, responsable y fechas. Toda mutación efectiva registra versión y auditoría en la misma transacción.

| Estado actual | Edición o responsable | Estados destino                         |
| ------------- | --------------------- | --------------------------------------- |
| `pending`     | Sí                    | `in_progress`, `completed`, `cancelled` |
| `in_progress` | Sí                    | `pending`, `completed`, `cancelled`     |
| `completed`   | —                     | —                                       |
| `cancelled`   | —                     | —                                       |

Una transición al mismo estado se rechaza. Se aprobó el retorno de `in_progress` a `pending`. Completar directamente desde `pending` cubre trabajo resuelto sin registrar un inicio. La edición usa un comando separado de la transición.

## Permisos

| Actor con cuenta activa                                               | Listar histórico, incluso en Project cerrado | Crear, editar y transicionar en Project activo | Finalizar Volunteer Assignment | Cerrar Project |
| --------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------- | ------------------------------ | -------------- |
| Administrator con `project.manage`                                    | Sí                                           | Sí                                             | Sí                             | Sí             |
| Project manager con scope exacto activo                               | Con `project.read_assigned`                  | Con `project.manage_assigned`                  | Con `project.manage_assigned`  | —              |
| Manager sin scope exacto vigente, otros roles, cuenta inactiva o anon | —                                            | —                                              | —                              | —              |

La finalización y el cierre mantienen sus requisitos y bloqueos vigentes. Ser responsable en Tasks no otorga acceso. Las RPC de lectura aplican autoridad antes de comprobar existencia. Las mutaciones derivan actor de `auth.uid()`, vuelven a comprobar el permiso en la transacción y verifican IDs dentro del Project solicitado. La UI usa capacidades para mostrar acciones y PostgreSQL decide su ejecución.

## Esquema, RPC y auditoría

Una migración nueva agrega `public.project_tasks` y amplía los guards existentes. El esquema parte vacío y los proyectos ya cerrados quedan sin tareas.

| Columna                                         | Tipo y reglas                                                                                                                                                                                                   |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `project_id`                              | `id` es la PK UUID generada. `project_id` es obligatorio y referencia Project con `ON DELETE RESTRICT`. Ambos inmutables.                                                                                       |
| `title`, `description`                          | Texto canónico, con checks de presencia/longitud y descripción nullable.                                                                                                                                        |
| `priority`, `status`                            | Texto obligatorio con checks de valores y defaults `normal`, `pending`.                                                                                                                                         |
| `due_on`                                        | `date` nullable. Fecha finita y representable en el formato civil del contrato.                                                                                                                                 |
| `assignment_id`                                 | UUID nullable. FK compuesta `(project_id, assignment_id)` hacia `project_volunteer_assignments(project_id, id)`, `MATCH SIMPLE`, `ON DELETE RESTRICT`. Añadir la restricción única compuesta que soporta la FK. |
| `revision`                                      | `integer NOT NULL DEFAULT 1`, mayor que cero. Incremento de uno por mutación efectiva, decidido por PostgreSQL.                                                                                                 |
| `created_at`, `updated_at`, `status_changed_at` | `timestamptz` con origen servidor. Creación inmutable. `status_changed_at` cambia solo al transicionar. Checks de coherencia temporal.                                                                          |

El listado usa `(project_id, created_at DESC, id)`. El cierre consulta el índice parcial `(project_id) WHERE status IN ('pending', 'in_progress')`. La comprobación de finalización y las referencias históricas de la FK usan `(project_id, assignment_id) WHERE assignment_id IS NOT NULL`. Verificar los planes de consulta antes de añadir índices para filtros específicos.

RLS habilitada sin policies permisivas. Revocar todos los grants de tabla a `PUBLIC`, `anon` y `authenticated`. RPC explícitas `SECURITY DEFINER` con `search_path = ''`, nombres cualificados y ejecución solo a `authenticated`. Revocar ejecución de helpers y triggers a esos roles y `PUBLIC`. Sin escrituras directas ni uso de `service_role` desde la aplicación.

| RPC                       | Contrato                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_project_tasks`      | Project y filtros opcionales por estado, prioridad, Assignment exacta o sin responsable, y vencidas. Orden `created_at DESC, id ASC`, páginas acotadas con cursor y señal de siguiente página. Devuelve campos de tarea y bandera calculada de vencimiento. Aplica el filtro antes de paginar y devuelve hasta `requested_limit + 1` filas. El siguiente cursor corresponde al último ID mostrado, sin incluir la fila adicional. |
| `get_project_task`        | Project y Task exactos. Misma autoridad y proyección que el listado. Permite recargar tras un conflicto aunque el cambio concurrente haya sacado la tarea del filtro actual.                                                                                                                                                                                                                                                      |
| `create_project_task`     | Project y campos editables. Fija estado, versión y fechas en servidor. Devuelve la proyección canónica.                                                                                                                                                                                                                                                                                                                           |
| `update_project_task`     | Project, Task, revisión esperada y campos editables completos. `null` desasigna. Si la revisión coincide y los valores normalizados son iguales, devuelve la fila sin incrementar ni auditar.                                                                                                                                                                                                                                     |
| `transition_project_task` | Project, Task, revisión esperada y destino. Valida la matriz bajo lock y devuelve la fila actualizada.                                                                                                                                                                                                                                                                                                                            |

Calcular el día de referencia del listado en PostgreSQL con una zona explícita y el reloj del servidor. La UI presenta `due_on` como fecha civil y recarga al volver al detalle o refrescar la consulta. El cursor se reinicia al cambiar Project o filtros. Reutilizar la proyección de Assignments del detalle para mostrar nombres, con IDs de ocurrencia como claves, sin duplicar datos de contacto ni agregar búsquedas. Tratar un ID histórico aún sin nombre cargado como referencia, refrescando el detalle.

Un trigger de guard protege identidad, cambios de estado, vigencia del responsable, fila terminal, Project activo y prohibición de DELETE. Una actualización de Assignment posterior a la terminalización conserva el vínculo. Las rutas autorizadas de escritura deben adquirir los locks antes del DML. Los triggers validan bajo ese protocolo sin adquirir locks de ancestros desde una fila hija ya bloqueada.

Un trigger `AFTER INSERT OR UPDATE` agrega un evento por cambio efectivo mediante el formato actual de `audit_logs`. Acciones `project_task.created`, `project_task.updated` y `project_task.status_changed`, con actor derivado del JWT, ID de tarea, campos modificados y estados técnicos cuando corresponda. La metadata técnica incluye `revision` para reconstruir el orden y, cuando cambia `assignment_id`, `previous_assignment_id` y `new_assignment_id` como UUID o `null` explícito. La creación con responsable registra el alta del vínculo. El check de metadata amplía exclusivamente los eventos de Tasks y conserva la validación y el permiso `audit.read` vigentes. Los valores de título, descripción, nombres y payloads quedan fuera de auditoría. Una falla de auditoría revierte la mutación.

## Integración, autorización transaccional y concurrencia

1. **Mutaciones de Tasks.** Reusar `lock_project_mutation_authority` de la [migración 0008](../../supabase/migrations/202609020008_project_authorization_hardening.sql). Adquirir los locks en este orden. Cuenta activa `FOR SHARE` → scope contextual vigente `FOR SHARE` si aplica → Project `FOR UPDATE` → Assignment destino `FOR SHARE` si se asigna o conserva un responsable en una edición → Task `FOR UPDATE` para edición o transición. No se requiere bloquear el responsable anterior al desasignar o reasignar, ni la Assignment histórica al transicionar. El lock de Project serializa esas operaciones frente a la finalización. Comprobar Project activo, Assignment del Project exacto y activa, y Task del Project exacto. Las lecturas auxiliares posteriores al lock de Project no sustituyen la revalidación de la fila bajo lock.
2. **Cierre.** `close_project` hoy comprueba `project.manage` y toma Project `FOR UPDATE`. Para este flujo se propone anteponer cuenta activa `FOR SHARE` y comprobar ese mismo permiso global bajo lock. Mantener firma, proyección y grants. Ampliar `guard_project_update` de la [migración 0006](../../supabase/migrations/202608260006_project_activities.sql) para rechazar `project_has_open_tasks` en `active → closed`, después de los guards de Assignments activas y Activities programadas. El guard consulta tareas bajo el lock común de Project. No se cancelan tareas automáticamente.
3. **Finalización de Assignment.** Conservar la RPC efectiva de 0008 y su secuencia de locks. Autoridad → Project `FOR UPDATE` → Assignment `FOR UPDATE`. Ampliar `guard_project_assignment_change` de la [migración 0007](../../supabase/migrations/202609010007_project_activity_participations.sql) con `assignment_has_open_tasks` después del guard vigente de Participations programadas. Usar el ID de la ocurrencia y proyecto exactos. El guard se ejecuta en la actualización de `ended_at`. Mantiene la auditoría vigente al finalizar y no edita tareas. Mantener el orden al reutilizar la RPC desde cualquier cliente.
4. **Revocación.** Task y finalización conservan el prefijo existente de cuenta/scope. Suspensión o revocación serializa frente al lock de cuenta y la remoción de scope frente al lock de scope. Si la revocación gana, denegar tras la espera. Si la escritura gana, puede confirmarse bajo la autoridad vigente que bloqueó. Close global omite scope y aplica el mismo orden cuenta → Project. Activities, Participation y Attendance siguen tomando Project antes de sus filas hijas.
5. **Ediciones concurrentes.** La UI captura la revisión al abrir el editor o mostrar el control de transición. Tras verificar la fila bajo lock, la RPC compara la revisión antes de resolver errores de lifecycle de la tarea o elegibilidad de la Assignment y antes de tratar una edición como idéntica. Una revisión desactualizada devuelve `project_task_revision_conflict` y no genera auditoría. Evita perder ediciones incluso si el estado visible no cambió. Un cambio de prioridad, texto o responsable también invalida una transición preparada sobre la versión anterior.

Usar códigos estables. `permission_denied` usa 42501. Para Task/Project ausente o fuera de la tupla autorizada se usa P0002. Para entrada inválida o destino desconocido se usa 22023. Las reglas de lifecycle, elegibilidad, revisión e impedimentos usan 23514. Aplicar mensajes seguros del adaptador y preservar el orden de errores vigentes en cierre/finalización. Si coinciden dos impedimentos, al resolver el primero se puede exponer el siguiente.

| Carrera                                                   | Garantía observable                                                                                                                                    |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Crear tarea ↔ cerrar Project                              | Si crea primero, el cierre detecta la abierta. Si cierra primero, el alta detecta Project cerrado.                                                     |
| Completar/cancelar la última abierta ↔ cerrar             | Con los demás requisitos satisfechos, resolver primero habilita el cierre. Si el cierre llega primero, se rechaza y puede reintentarse.                |
| Asignar/reasignar a A ↔ finalizar A                       | El alta o la reasignación que llega primero impide finalizar A. Si la finalización llega primero, A deja de ser elegible.                              |
| Resolver, desasignar o mover de A ↔ finalizar A           | El cambio que libera A permite finalizarla si llega primero y no quedan otros impedimentos. En el orden inverso, el primer intento de finalizar falla. |
| Edición ↔ edición o transición y transición ↔ transición  | Con la misma revisión, una sola mutación efectiva gana. El perdedor relee y recibe conflicto.                                                          |
| Mutar ↔ revocar permiso, suspender cuenta o retirar scope | El resultado sigue el orden de adquisición de los locks de autoridad y conserva el estado/auditoría del ganador.                                       |

## TypeScript y experiencia de uso

- `projects/domain` contiene `ProjectTask`, `ProjectTaskStatus`, `ProjectTaskPriority`, input de formulario y valor canónico, validación de fecha civil y predicados de estado. Usar un `number` entero validado para la revisión. Los IDs de entidades y la fecha civil se representan como valores del contrato de dominio.
- `projects/application` define `ProjectTaskGateway` y `ProjectTaskService` con métodos `list(projectId, query)`, `get(reference)`, `create(projectId, input)`, `update(version, input)` y `transition(version, target)`. La referencia lleva Project y Task exactos. La versión agrega la revisión esperada. Los comandos usan `Result` existente. Las capacidades del detalle presentan las acciones disponibles. Tasks delega autorización global y contextual a las RPC. `list` devuelve una página de filas con Task y bandera de vencimiento. Mapear el conflicto de revisión a `task-stale` en `AppErrorCode`, siguiendo el precedente de `attendance-stale`.
- Infraestructura incorpora un adaptador Supabase con los tipos RPC actualizados y validación de proyecciones en ejecución, como Activities y Attendance. Mapear los nuevos impedimentos también en el gateway de Project Management. Componer desde `index.ts` y `apps/web/src/app/composition/application-services.ts`. El router inyecta el servicio en el detalle existente. Dominio/aplicación desconocen React, navegador, SQL, Supabase y los internos de Identity o Volunteers.
- `ProjectDetailPage` incorpora la sección Tareas junto a Activities, con lista, formulario, controles de transición y filtros por estado, prioridad, responsable y vencimiento. El selector de edición ofrece Assignments activas y «Sin responsable». El histórico muestra el nombre mínimo y distingue ocurrencias finalizadas. El filtro permite seleccionarlas. Mostrar «Vencida» con texto accesible además del estilo. Conservar filtros e histórico en Project cerrado y retirar controles de mutación.
- Reusar componentes, mensajes y patrón de editor con clave por Project/Task. Proteger el cambio de ruta, filtros y sesión contra respuestas tardías. En un conflicto de revisión, recargar la fila conservando el borrador por separado y exigir confirmación explícita sobre la versión nueva para guardar. Ante un resultado de guardado incierto, refrescar antes de ofrecer otro intento. Refrescar lista y datos de Assignment al resolver/reasignar/desasignar o finalizar, y mostrar los nuevos impedimentos en las acciones vigentes con acceso a la lista filtrada correspondiente. Los bloqueos del servidor prevalecen sobre lo que mostraba la página.

## Decisiones aprobadas

| Decisión                                     | Recomendación                                                                                                                                                                                      |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Alcance de «Project cerrado en solo lectura» | Aplicar a Tasks y mantener las correcciones vigentes de metadata del Project y la administración de scope. Congelar todo el Project cambiaría un contrato existente y requiere decisión explícita. |
| Responsable y autoridad                      | Responsable por ocurrencia de Volunteer Assignment. Mantener a project_manager como gestor solo con scope vigente y reservar el cierre a administrator.                                            |
| Progresión y terminalidad                    | Permitir completar o cancelar desde ambos estados abiertos y alternar entre `pending` e `in_progress`. Los estados terminales son inmutables.                                                      |
| Semántica de vencimiento                     | Día civil inclusivo en `America/La_Paz`, permitir fechas pasadas y señalar vencimiento solo en tareas abiertas.                                                                                    |
| Nivel de histórico                           | Conservar la fila terminal y reconstruir cada cambio de responsable con el valor anterior, el nuevo y la revisión del evento.                                                                      |

## Riesgos y mitigaciones

- El orden inverso Project/Assignment/Task permitiría carreras o deadlocks. Usar el lock compartido de Project para serialización y probar ambos órdenes con conexiones reales. El DML privilegiado de mantenimiento debe respetar el mismo protocolo.
- Una reutilización de Volunteer ID en el selector o el guard mezclaría ocurrencias históricas. Usar FK compuesta, IDs exactos y pruebas con reasignación posterior de la misma persona.
- Un filtro aplicado después de la paginación ocultaría impedimentos. Aplicar filtros en SQL y verificar paginación, zona civil y cambio de día con pruebas deterministas.
- Cambiar la prioridad de errores de las RPC integradas rompería respuestas que la UI ya distingue. Conservar primero los guards actuales y comprobar sus regresiones.

## Fases, validaciones y criterios de aceptación

| Fase                    | Entrega y evidencia requerida                                                                                                                                                                                                                                                    |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Diseño y aprobación  | Revisar plan contra contratos y resolver las decisiones de producto. Registrar la aprobación antes de iniciar implementación.                                                                                                                                                    |
| A. PostgreSQL           | Migración forward-only, RLS, RPC, guards, auditoría y pruebas pgTAP. Supabase local con `corepack pnpm db:reset`, `corepack pnpm exec supabase db lint --local --level warning` y `corepack pnpm db:test`. Integrar el arnés Tasks en `corepack pnpm projects:test:concurrency`. |
| B. Integración frontend | Contratos estrictos, validación, composición, detalle, filtros, historial, guards y documentación. Cubrir con Vitest y MSW, preparar el recorrido Playwright con persistencia real, ejecutar `verify` sin caché y revisar arquitectura, seguridad y QA.                          |

- **pgTAP:** probar defaults, normalización, fechas y constraints, FK cruzada, Assignment finalizada, todas las transiciones y ausencia de DELETE. Cubrir cada combinación de autoridad relevante, alcance ajeno, cuenta inactiva, lectura histórica, denegación de operaciones directas y helpers privados. Comprobar los guards antiguos y nuevos, auditoría sin valores personales, ausencia de evento en un no-op/rechazo y rollback conjunto.
- **Concurrencia PostgreSQL:** ejecutar ambos órdenes de las carreras de la matriz con barreras verificables de bloqueo y conexiones separadas. Confirmar resultados, estado final y conteo de eventos. Todo Project cerrado carece de tareas abiertas, toda Assignment finalizada carece de tareas abiertas asignadas y cada versión admite una sola mutación efectiva. Cubrir también una transición concurrente con un cambio de responsable.
- **Vitest:** validar reglas puras y paridad de límites/fecha, permisos y payloads del servicio, parsing y errores del gateway, y affordances de lectura/edición, filtros, revisión desactualizada y aislamiento del editor frente a cambio de proyecto o respuestas tardías.
- **Playwright:** administrator crea con defaults, edita campos, usa filtros y reconoce vencidas, avanza y terminaliza. Comprobar que cierre falla por tarea abierta no asignada y que finalizar una Assignment falla por tarea abierta asignada. Resolver los impedimentos, cerrar y leer el histórico sin controles de edición. Verificar permisos de manager con y sin scope y ausencia de acceso de volunteer. Usar sesiones separadas para comprobar recarga y conflicto entre dos editores.

El incremento se acepta cuando los recorridos autorizados funcionan desde el detalle, los dos impedimentos se aplican incluso a llamadas RPC directas, el histórico sobrevive a la finalización y al cierre, los cambios concurrentes y revocaciones preservan los invariantes, y quedan evidencias de regresión para Projects, Assignments, Activities, Participation y Attendance.

## Progreso

- [x] Verificar el worktree exacto y reconstruir los contratos vigentes.
- [x] Redactar la propuesta de dominio, seguridad, integración, UI y validación.
- [x] Aprobar las decisiones funcionales.
- [x] Implementar la migración 0015, las pruebas pgTAP y el harness de concurrencia.
- [x] Verificar la fase A en PostgreSQL 17.11 descartable.
- [x] Integrar contratos, interfaz, pruebas y documentación en una sola fase frontend.
- [x] Completar Quality hospedado con Supabase local de CI y Playwright real.

## Descubrimientos

- El cierre vigente retiene el Project hasta confirmar la transacción y ya concentra los impedimentos existentes en el guard de actualización.
- La finalización ya serializa bajo Project y Assignment. Las tareas pueden compartir ese orden sin depender de las filas de Activity ni Attendance.
- Attendance comprueba un estado esperado. En Tasks varios cambios válidos conservan el mismo estado y requieren una revisión propia.

## Decisiones durante la ejecución

- La propuesta reutiliza permisos y scope vigentes, con defensas de base de datos sobre el mismo Project. La revisión de cuenta propuesta para close refuerza ese flujo concreto.
- El diseño no exige una migración de datos existentes. Los cambios futuros se agrupan en migración y pruebas, integración web y, por último, cobertura de recorrido y cierre.
- Las revisiones especializadas de solo lectura confirmaron el orden de locks, la diferencia entre Assignment de voluntario y scope de manager, y la excepción vigente de edición de metadata después del cierre.

## Resultado de la fase PostgreSQL

El 2026-11-29 se aprobó el diseño con retorno de `in_progress` a `pending` y reconstrucción de los cambios de responsable. La fase A añadió [la migración 0015](../../supabase/migrations/202611290015_project_tasks.sql), [la suite pgTAP](../../supabase/tests/0015_project_tasks.test.sql) y [el harness](../../scripts/project-tasks-concurrency.test.mjs). El script raíz de concurrencia incluye Tasks y se conserva su integración con Quality.

- Los guards conservan la precedencia de los impedimentos vigentes. `close_project` conserva firma y capacidad global, y bloquea primero la cuenta. La asignación finalizada mantiene su contrato y el nuevo guard consulta por ocurrencia exacta.
- La metadata de Tasks incluye solo una revisión positiva y, cuando corresponde, dos valores técnicos de Assignment. El reemplazo del CHECK valida los registros de auditoría existentes y requiere tomar un lock sobre esa tabla durante la migración. Planificar el despliegue de acuerdo con el volumen real de auditoría.
- La normalización SQL usa el conjunto ECMAScript de espacios de forma explícita. La fase B debe contar puntos de código para coincidir con `char_length` y conservar la fecha límite como fecha civil.

### Evidencia de verificación

- Prettier 3.9.6 y ESLint aprobaron los archivos aplicables. `node --check` aprobó el harness. La comprobación de arquitectura pasó sus cuatro casos negativos.
- Las suites de aislamiento y orquestación pasaron 37 pruebas sin iniciar servicios. El contrato estático del script raíz ahora incluye Tasks.
- El parser de PostgreSQL validó 32 sentencias de migración, 13 cuerpos PL/pgSQL y las 39 consultas embebidas del archivo pgTAP.

### Verificación real del 2026-11-29

Se reutilizó el bootstrap verificado de AUD-002, con imagen Supabase PostgreSQL 17.11.0.002 y Auth 2.197.0 en modo migración. Los contenedores usaron `network=none`, cero puertos y conexiones por socket. Las 15 migraciones se registraron con SHA-256, y la huella de las tres filas sintéticas de auditoría existentes coincidió antes y después de 0015.

| Verificación                                                             | Resultado                                                                                                                                                                                                        |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Supabase CLI 2.109.1 DB lint por socket                                  | Código 0, sin errores de esquema en `extensions` ni `public`.                                                                                                                                                    |
| pgTAP con el mismo `pg_prove:3.36` y descubrimiento recursivo de Quality | 11 suites y 714 aserciones aprobadas, incluidas 65 de Tasks y 122 de Account Lifecycle. Las huellas de las 20 tablas comprobadas se conservaron tras el rollback.                                                |
| Script de concurrencia que invoca Quality                                | 62/62 en dos ejecuciones, 12 de Tasks y 50 regresiones de Projects. Los guards conservaron la precedencia, y las carreras comprobaron revisión, estado y auditoría.                                              |
| Arnés de administración de cuentas de AUD-002                            | 23/23 escenarios, más el test padre de Node.                                                                                                                                                                     |
| Consulta final                                                           | Cero deadlocks en `pg_stat_database`, sesiones cliente residuales, proyectos cerrados con tareas abiertas, tareas abiertas con Assignment finalizada, inconsistencias de revisión y auditoría huérfana de Tasks. |

El flujo local reprodujo el descubrimiento y la ejecución de los dos gates SQL de [Quality](../../.github/workflows/quality.yml) sin disparar GitHub Actions. El subcomando `test db` requiere que su CLI acceda a Docker para lanzar `pg_prove`. Se ejecutó directamente el mismo runner oficial, con idénticos filtros de archivos y un socket local compartido en modo de solo lectura. Las pruebas de Auth HTTP, Mailpit y navegador quedaron fuera del entorno autorizado.

El arnés preexistente de Participation dejó 15 eventos sintéticos de `project_assignment` por un nombre de entidad distinto en el filtro de limpieza. Esto hizo fallar una aserción histórica de conteo al ejecutar pgTAP después de concurrencia. El orden de Quality ejecuta pgTAP primero. Se restauró y verificó la huella exacta del seed en la instancia propia, y la corrida oficial de `pg_prove` pasó. Se conservaron el arnés de Participation y todas las assertions.

### Bloqueo de auditoría y clasificación

Se observó un `AccessExclusiveLock` desde el `ALTER TABLE` hasta terminar su transacción. Un lector con `AccessShareLock` y un escritor con `RowExclusiveLock` quedaron bloqueados y avanzaron al liberar el lock. El `ALTER` tardó 2,182 ms con 3 filas, 1,184 s con 100.003 y 12,902 s con 1.000.003. Son mediciones sintéticas sin contención previa. En un despliegue, la espera para adquirir el lock y el resto de la transacción pueden prolongar el impacto. Planificar la ventana con el volumen de auditoría del destino.

**GO para iniciar el frontend.** La verificación pasó en el alcance PostgreSQL y no requirió corregir el código de Tasks. Se eliminaron los contenedores y volúmenes propios y se comprobó que permanecían los seis contenedores preexistentes.

## Resultado de la fase frontend

En la rama `codex/stabilized-main` se incorporaron [contratos y casos de uso](../../apps/web/src/modules/projects/application/project-task-service.ts), [adaptador Supabase](../../apps/web/src/modules/projects/infrastructure/supabase-project-task-gateway.ts), [sección y editor](../../apps/web/src/modules/projects/presentation/project-tasks-section.tsx) y [recorrido funcional](../product/user-journey.md). Se conservan las cinco RPC de 0015. Las mutaciones usan revisión esperada y la lectura usa vencimiento y cursor de PostgreSQL. La sección reutiliza las asignaciones del detalle y distingue ocurrencias históricas. Los dos guards ofrecen enlaces por estado abierto, con filtro por ocurrencia para finalización.

La revisión de arquitectura confirmó que Projects conserva su API pública y que PostgreSQL decide la autoridad. La revisión de seguridad confirmó la proyección mínima, las firmas, la auditoría y el orden de los gates. La revisión QA comprobó selectores, fixtures y carreras. Se corrigieron la pérdida de borradores en conflictos, el reenvío prematuro tras respuestas inciertas y la posibilidad de que un refresco borrara un impedimento de otra operación. TypeScript normaliza también los espacios internos, como la función SQL validada. Los cambios se hicieron sin modificar migraciones, seeds, dependencias ni el harness histórico.

### Validación local y preparación de Quality

| Gate                                                    | Resultado                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node y pnpm                                             | Node 22.18.0 comprobado también al ejecutar desde el paquete web. pnpm 11.9.0 e instalación offline con lockfile congelado.                                                                                                                                                        |
| Vitest focalizado                                       | 103/103. Contratos, formulario, cambios de responsable, transiciones, conflictos, filtros, aislamiento, autoridad y los dos guards.                                                                                                                                                |
| MSW focalizado                                          | 19/19. Firmas HTTP, revisión, errores seguros, proyecciones y paginación. Los fixtures a ambos lados de medianoche comprueban el traspaso de la bandera del servidor y la conservación de la fecha civil.                                                                          |
| `corepack pnpm verify` con `TURBO_CACHE=local:,remote:` | Código 0. Formato, lint, límites, TypeScript, 469 unitarias, 23 integraciones, 33 pruebas de orquestación, 12 de SMTP y build. Turbo reportó 0 tareas en caché.                                                                                                                    |
| Edge Functions e aislamiento de Quality                 | 33/33 y 4/4, respectivamente.                                                                                                                                                                                                                                                      |
| PostgreSQL 17.11, DB lint, pgTAP y concurrencia         | Evidencia de la fase A registrada arriba. El backend conserva ese diff.                                                                                                                                                                                                            |
| Playwright real                                         | Dos escenarios añadidos al [spec de Tasks](../../apps/web/tests/e2e/project-tasks.spec.ts). El comando raíz `corepack pnpm test:e2e` se detuvo en el preflight porque el gateway GoTrue local no respondía. Queda pendiente la ejecución con la instancia desechable del workflow. |

El [workflow Quality](../../.github/workflows/quality.yml) recoge automáticamente el spec y el harness de la fase A. Se conserva el orden de pgTAP antes de concurrencia y el reset posterior previo a E2E. La [deuda TD-012](../governance/technical-debt.md) registra la limpieza histórica de Participation.

GitHub reporta visibilidad pública. Los fixtures nuevos son sintéticos, las cuentas usan `example.invalid`, se excluyen entorno local, reportes y trazas, y el workflow no sube esos artefactos. El escaneo de patrones de credenciales y el de código de Tasks no arrojaron coincidencias. Quality se ejecuta en el PR borrador de `feature/project-tasks-v1` contra `main`. La revisión previa a la publicación confirmó la base `7c21e84`, 15 migraciones SQL y 27 casos Playwright declarados. La revisión final también detectó que el editor podía volver a habilitar Guardar después de observar un estado terminal en el listado. Se corrigió para conservar el borrador en solo lectura y permitir descartarlo. La regresión focalizada pasó junto con las otras ocho pruebas de la sección.

### Quality hospedado — PR 12

La rama se publicó en el [PR borrador 12](https://github.com/grovergonzalez8/Sistema-Voluntariado/pull/12) con base `7c21e84`. El commit de PostgreSQL es `cf998f5` y el commit inicial del frontend es `8415f65`.

| Ejecución                                                                                                            | Evidencia                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Quality 31, intento 1](https://github.com/grovergonzalez8/Sistema-Voluntariado/actions/runs/46346387442/attempts/1) | Aplicó las 15 migraciones, aprobó DB lint, 714 aserciones pgTAP, 62 escenarios de concurrencia, 470 pruebas unitarias y 23 de integración. El gateway devolvió HTTP 502 en el preflight GoTrue y Playwright no inició. La limpieza del stack pasó. |
| [Quality 31, intento 2](https://github.com/grovergonzalez8/Sistema-Voluntariado/actions/runs/46346387442/attempts/2) | El mismo SHA superó el preflight. Pasaron los 25 casos Playwright existentes. Los dos nuevos encontraron que el buscador de etiquetas exactas de Playwright incluía las opciones del selector al buscar «Prioridad». La limpieza del stack pasó.   |

Se asociaron etiquetas explícitas con los selectores del editor y de filtros. La prueba focalizada ahora comprueba que el texto de cada etiqueta de selección del editor es independiente de las opciones. Pasaron 9/9 pruebas de la sección y el lint focalizado. Se conservaron las aserciones Playwright y el workflow.

[Quality 33](https://github.com/grovergonzalez8/Sistema-Voluntariado/actions/runs/46348293706) aprobó todos los pasos con la punta `09a97d8b6ce9487a42da6acfcd0e2e872af8d420`. GitHub Actions ejecutó la combinación sintética `cd5c56d4b88da3ddbd5b9589cae05e6c61302b2d` contra la base indicada arriba. Los commits `da9205c` y `09a97d8` contienen la corrección de etiquetas y el ajuste de tipado estricto de la regresión.

| Gate hospedado         | Evidencia                                                                                                                                                                                                               |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Aplicación             | Node 22.18.0 y pnpm 11.9.0. `verify` pasó con formato, lint, arquitectura, TypeScript, build, 470 unitarias y 23 integraciones. Son las 469 unitarias de la fase frontend más la regresión de terminalidad concurrente. |
| Aislamiento y arranque | 4/4 pruebas del verificador. Publicaciones Docker efectivas en loopback, comprobadas en el arranque antes del seed y después de cada reset.                                                                             |
| Migraciones y DB lint  | 15 migraciones aplicadas por reset con Supabase CLI 2.109.1 e imagen PostgreSQL 17.6.1.143. DB lint no encontró errores. La evidencia independiente en PostgreSQL 17.11 permanece documentada en la fase A.             |
| pgTAP y concurrencia   | 11 suites, 714 aserciones. Después de pgTAP, 62/62 escenarios de concurrencia de Projects.                                                                                                                              |
| Auth y Edge Functions  | Contrato Auth y 8 escenarios de concurrencia de invitaciones aprobados, reset posterior y 33 pruebas del handler aprobadas.                                                                                             |
| Playwright Chromium    | 27/27 con persistencia real, incluidos los 25 previos. Tasks cubre alta, edición, responsable, filtros, vencimiento, transición, conflicto, revocación, ambos impedimentos y lectura histórica tras recarga.            |
| Teardown               | La comprobación posterior a E2E confirmó que no quedó un Edge Runtime del proyecto. La limpieza de Supabase y de la red propia terminó con éxito.                                                                       |

La repetición sobre el mismo SHA superó el HTTP 502 observado en el primer preflight, antes de corregir las etiquetas. El workflow y el arnés histórico de Participation se conservaron. La incidencia queda registrada como intermitencia observada del entorno hospedado.

**GO técnico para merge.** El bloqueo `ACCESS EXCLUSIVE` de `audit_logs` en 0015 se mantiene como riesgo de despliegue. Antes de aplicar en otro entorno, la ventana debe considerar el volumen de auditoría y la contención hasta confirmar la transacción. TD-012 sigue abierta.

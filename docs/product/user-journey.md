# Recorridos de cuenta

```mermaid
flowchart LR
  A["Actor autorizado"] --> B["Crear invitación"]
  B --> C["Reserva idempotente en PostgreSQL"]
  C --> D["Auth envía correo a Mailpit"]
  D --> E["Invitado abre enlace"]
  E --> F["Auth establece sesión"]
  F --> G["Aceptar una vez"]
  G --> H["pending_profile"]
  H --> I["Contraseña en Auth + perfil mínimo"]
  I --> J["Rol inicial protegido"]
  J --> K["active"]
```

La invitación vencida, revocada, sustituida o ya aceptada no concede acceso aunque
su link todavía consiga autenticar en Auth. PostgreSQL exige la generación exacta
firmada en `app_metadata` y el acceptance challenge de esa entrega para aceptar y
completar onboarding. El challenge RAW viaja únicamente en el redirect y se elimina
del query string al entrar al flujo; no se guarda en storage ni se muestra en logs.
Administrator puede
sustituir una invitación abierta o crear una sucesora para una revocada/vencida
dentro de la misma cuenta; si Auth ya confirmó la identidad, la recuperación exige
revisión humana. Durante `pending_profile` solo el contexto de la invitación
aceptada puede completar onboarding. El registro público permanece desactivado.

Replace y resend rotan el challenge: solo el enlace más recientemente entregado
puede aceptar la invitación vigente. La operación Auth se distingue de la entrega
física del correo; un estado `recovery_required` queda cerrado para autoridad hasta
que el flujo de recuperación administrativa verifique el vínculo Auth–Account–Invitation.

Si Auth confirmó la identidad pero la cuenta quedó `invited` con una invitación
terminal, administrator puede usar recuperación verificada. El sistema comprueba
el vínculo Auth–Account–Invitation, rota challenge y envía un correo Auth; no activa
la cuenta ni concede rol. La persona destinataria debe aceptar el enlace y completar
onboarding como en el recorrido normal. Ownership ambiguo termina en
`recovery_required` sin autoridad.

## Administración

Administrator puede buscar cuentas, consultar detalle, conceder o retirar roles permitidos, suspender, archivar y reactivar con confirmación y motivo. Coordinator ve exclusivamente el alcance originado por sus invitaciones y solo crea invitaciones `volunteer`. El servidor vuelve a validar cada acción aunque la UI o una petición hayan sido manipuladas.

## Padrón administrativo

Administrator puede abrir Voluntarios, buscar y ordenar todo el padrón mediante consultas paginadas, registrar una persona, consultar detalle y editar los tres campos actuales. Si correo o teléfono coinciden exactamente con otro registro, la UI muestra una advertencia y exige confirmación explícita; el nombre solo no bloquea.

Para Excel, administrator descarga una plantilla, selecciona un `.xlsx`, revisa válidas, inválidas y posibles duplicadas, elige expresamente cuáles duplicadas históricas incluir y confirma. Las inválidas siempre quedan fuera y el conjunto elegido se inserta completo o no se inserta. La exportación produce el conjunto lógico de la búsqueda y orden actuales, no solo la página visible. Ninguno de estos pasos crea cuenta, Auth, invitación ni onboarding.

## Proyectos administrativos

Administrator crea un proyecto activo con nombre y descripción opcional, busca una persona del padrón y la asigna directamente. Un mismo voluntario puede pertenecer simultáneamente a varios proyectos, pero no puede tener dos Project Volunteer Assignments activos en el mismo. Al finalizar, el timestamp de servidor cierra esa ocurrencia sin borrarla y permite una asignación futura nueva.

Un proyecto con Project Volunteer Assignments activos o Activities `scheduled` no puede cerrarse: la interfaz explica qué lifecycle debe terminalizarse primero y preserva la precedencia del error de Assignment. El proyecto cerrado sigue visible con todo su histórico y no admite nuevos Assignments ni mutaciones Activity.

Administrator puede buscar cuentas activas con rol `project_manager`, asignarlas a un proyecto activo, consultar el histórico y finalizar el scope. Un manager ve únicamente proyectos con scope activo. En ellos consulta detalle y Volunteers asignados, edita nombre/descripción y gestiona Assignments mientras el proyecto esté activo. Si el proyecto se cierra, conserva lectura histórica y edición descriptiva, pero no puede crear Assignments ni administrar lifecycle o managers. Suspensión, archivo, pérdida de rol/permiso o finalización del scope corta el acceso en la siguiente operación.

Administrator y manager contextual pueden crear Activities en Project activo, editar únicamente las programadas y completarlas o cancelarlas de forma irreversible. El listado muestra nombre, agenda, estado y ubicación opcional. Las terminales y todas las Activities de Project cerrado son históricas de solo lectura; el cierre no las completa, cancela, elimina ni modifica.

Dentro de una Activity, administrator y manager contextual ven Participants actuales e históricos, buscan solo Volunteers con Assignment activa al Project exacto, agregan una Participation y la finalizan explícitamente. Una Participation no finalizada en Activity programada bloquea finalizar el Assignment correspondiente. Activity terminal o Project cerrado mantiene incluso `ended_at is null` como histórico read-only, sin mutación automática.

Dentro de Activity Participants, administrator y manager contextual pueden registrar `Presente` o `Ausente` para cada Participation —aunque esté finalizada— cuando la Activity está completed y el Project permanece active. La ausencia de fila se muestra como `Sin registrar` solo después de una lectura exitosa. Las Activities scheduled/cancelled y los Projects closed conservan los estados como histórico read-only; un conflicto de corrección relee el estado autoritativo sin sobrescribirlo. No existe asistencia genérica, por horas o check-in, RSVP, responsable individual, recurrencia, calendario externo, aprobación, capacidad, autoinscripción, scope genérico ni acceso para coordinator o voluntarios.

## Tareas del proyecto

En **Tareas**, administrator y project manager con alcance vigente pueden organizar el trabajo de un proyecto activo. Una tarea nace pendiente, con prioridad normal y responsable opcional. El formulario permite cambiar título, descripción, prioridad, fecha límite y responsable. El selector ofrece únicamente asignaciones activas de ese proyecto y permite dejar la tarea sin responsable.

Una tarea pendiente se puede iniciar, completar o cancelar. Una tarea en curso puede volver a pendiente, completarse o cancelarse. Completar o cancelar requiere confirmación. El historial conserva el responsable de la ocurrencia exacta aunque la asignación finalice. Las tareas terminales y las de proyectos cerrados se consultan en solo lectura.

Los filtros combinan estado, prioridad, instancia de asignación o ausencia de responsable, y vencimiento. La fecha límite es inclusiva y una tarea abierta se marca vencida a partir del siguiente día civil en America/La_Paz. **Actualizar tareas** vuelve a consultar PostgreSQL. Si alguien guardó una edición concurrente, la pantalla conserva una copia del borrador y exige revisar la revisión vigente para volver a guardar.

PostgreSQL impide cerrar un proyecto si quedan tareas abiertas, después de comprobar asignaciones activas y actividades programadas. También impide finalizar una asignación con tareas abiertas a su cargo, después de comprobar participaciones en actividades programadas. El mensaje enlaza a tareas pendientes o en curso. Completar, cancelar, reasignar o desasignar libera el impedimento de esa asignación.

## Grupos administrativos

El menú **Grupos** abre `/app/admin/groups` con `group.read`. El listado permite buscar por nombre, filtrar por estado y navegar por páginas. La fecha de alta, el estado y el UUID distinguen grupos con el mismo nombre. Con `group.manage`, **Crear grupo** abre el alta y **Editar grupo** aparece dentro de la ficha activa.

La ficha separa integrantes activos e historial. La búsqueda de candidatos usa el nombre del padrón y el selector identifica cada registro por UUID. Finalizar una membresía exige confirmar la ocurrencia exacta. Reincorporar al mismo Volunteer agrega otra ocurrencia. La pertenencia a otros grupos y las asignaciones de Projects son independientes.

**Archivar grupo** requiere confirmación. Si PostgreSQL encuentra membresías activas, la ficha muestra el impedimento y permite abrir la lista de integrantes activos. Un grupo archivado permite consultar su ficha y sus membresías. Ante un conflicto la aplicación refresca la ficha y conserva el borrador hasta que se adopte la revisión vigente o se descarte. Ante una respuesta incierta se consultan los datos guardados antes de otro intento explícito.

## Estados observables

- Invitaciones y cuentas: carga, vacío, error seguro, envío y confirmación.
- Estado bloqueado: `suspended` y `archived` redirigen a `/account-blocked`; PostgreSQL ya negó permisos.
- Cambio de identidad, estado o versión de autoridad: limpia toda caché sensible y vuelve a resolver el contexto.
- Cierre de sesión: limpia estado/caché y vuelve a `/login`.
- Padrón: carga, vacío orientado a alta/importación, sin resultados, error, éxito, paginación y preview/importación en proceso.
- Proyectos: carga, vacío, sin resultados, error, éxito, Assignments/managers/Activity Participants activos e históricos, Attendance cargando/error/`Sin registrar`/`Presente`/`Ausente`, Activities programadas/terminales, formularios accesibles, confirmaciones irreversibles, revocación de scope y cierre bloqueado con Assignments activos o Activities programadas.

La interfaz nunca promete alta pública ni módulos futuros.

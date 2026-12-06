# Mapa de contextos

```mermaid
flowchart LR
  Auth["Supabase Auth\nupstream"] -->|identidad, credenciales y enlace| Identity["Identity & Account Lifecycle"]
  Identity -->|actor activo y permisos efectivos| Profile["Volunteer Profile"]
  Identity -->|actor activo y permisos administrativos| Registry["Volunteer Registry"]
  Identity -->|cuenta, rol y permisos efectivos| Projects["Projects"]
  Registry -->|volunteer_id institucional| Projects
  Identity -->|actor| Audit["Audit"]
  Identity -->|estado, roles e invitaciones| Audit
  Profile -->|profile.updated| Audit
  Registry -->|created, updated, imported| Audit
  Projects -->|proyectos, actividades, participación, asistencia y tareas| Audit
  Identity -->|permisos efectivos| Groups["Volunteer Groups"]
  Registry -->|volunteer_id y nombre vigente| Groups
  Groups -->|grupos y ocurrencias de membresía| Audit
  Identity -. futuro .-> Accommodation["Accommodation"]
  Identity -. futuro .-> Finance["Finance"]
  Identity -. futuro .-> Incidents["Incidents"]
```

Supabase Auth es la fuente de credenciales, sesiones y enlaces de correo. Identity posee la cuenta de aplicación, invitaciones, roles, permisos, policies y transiciones. `accounts.auth_user_id` enlaza ambas fuentes; no se duplican credenciales ni tokens. Volunteer Profile no conoce tablas internas de autorización; recibe el actor mediante su puerto. Volunteer Registry recibe únicamente autoridad administrativa: sus registros no enlazan con Auth, cuentas ni perfiles y no provocan invitaciones u onboarding. Projects referencia esos registros institucionales por `volunteer_id` y posee Project Volunteer Assignments, scopes históricos de managers, Project Activities, la relación histórica Activity–Volunteer y Attendance 0..1 por Participation. La aplicación recibe capacidades por un puerto; PostgreSQL revalida cuenta, rol, permiso, scope, Project, Activity y Participation sin que Projects importe internals de Identity. Audit recibe escrituras privilegiadas controladas y no gobierna el dominio.

Projects posee también Project Tasks. Groups gestiona su propio ciclo de vida y las ocurrencias de membresía. Usa el UUID y una proyección de nombre del padrón. El router pasa capacidades efectivas a la interfaz y PostgreSQL autoriza las operaciones. Las membresías carecen de efectos sobre roles, alcance y recursos de Projects.

El alcance de coordinator es provisionalmente “origen propio”: solo observa cuentas e invitaciones cuyo `origin_invited_by` corresponde al actor. Los scopes organizacionales requieren otro hito y nuevas reglas.

## Flujo futuro de aprobación

El siguiente flujo sigue siendo conceptual, no implementado ni definitivo. Projects V1 asigna directamente y no usa este flujo:

```mermaid
stateDiagram-v2
  [*] --> Propuesta
  Propuesta --> EnRevision
  EnRevision --> Confirmada
  EnRevision --> Rechazada
  Propuesta --> Cancelada
```

Quedan pendientes responsables, transiciones, caducidad, concurrencia y permisos por alcance. No se crearán tablas hasta resolverlos.

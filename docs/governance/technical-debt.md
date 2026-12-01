# Registro de deuda técnica

| ID     | Deuda                                                 | Motivo                                                                                                                           | Condición para resolver                                         |
| ------ | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| TD-001 | Perfil usa last-write-wins                            | Un solo formulario y baja concurrencia esperada                                                                                  | Evidencia de ediciones simultáneas                              |
| TD-003 | Roles intermedios sin permisos                        | Matriz de negocio no aprobada                                                                                                    | Decisión del propietario                                        |
| TD-004 | Contacto de seguridad no publicado                    | Canal organizacional desconocido                                                                                                 | Propietario designa contacto                                    |
| TD-005 | Sin CSP de producción                                 | No existe despliegue                                                                                                             | Diseñar Cloudflare headers                                      |
| TD-006 | Sin invalidación global de refresh tokens al bloquear | RLS corta acceso inmediato y no existe operación productiva                                                                      | decidir política de sesión y Auth Admin                         |
| TD-007 | Reconciliación Auth/DB sin panel operativo            | Hito local expone estado/auditoría pero no runbook automatizado                                                                  | observabilidad y operación productiva                           |
| TD-008 | Scope coordinator basado solo en actor origen         | Projects V1 ya tiene scope explícito para managers; `project.manage` sigue global y faltan límites contextuales para otros roles | modelar scopes adicionales solo con requisitos reales           |
| TD-009 | TTL/rate limit de invitación son locales              | Falta política de entrega productiva                                                                                             | aprobar SMTP, retención, cuota y expiración                     |
| TD-010 | Project Detail conserva secciones históricas extensas | Activities y Participants tienen secciones propias, pero assignments/managers mantienen la página cerca de su límite de revisión | extraer por slice solo cuando vuelva a crecer                   |
| TD-011 | Email de invitación sin locale dinámico               | Supabase local usa un único template y no ofrece selección dinámica limpia por `preferred_locale`                                | adoptar una capacidad soportada del proveedor sin mailer propio |

| TD-012 | Limpieza incompleta del harness histórico de Participation | El filtro de limpieza usa un nombre de entidad distinto al de los eventos de asignación, por lo que quedaron 15 eventos sintéticos en la validación de 0021 | Alinear el filtro con `project_assignment` y comprobar rollback y huellas del seed antes y después. Quality ejecuta pgTAP antes de concurrencia. |

La deuda no autoriza pantallas falsas ni controles de seguridad incompletos.
Activity Attendance V1 cerró su recorrido PostgreSQL–UI y E2E canónico; sus
extensiones excluidas no se registran como deuda sin requisitos de producto.

La validación integral posterior a la estabilización con Node 22.18.0 y la integración de teardown con Supabase CLI están pendientes. Los [resultados y condiciones de piloto](../exec-plans/0019-stabilization-closeout.md#continuidad-piloto-y-producción) distinguen estos pendientes de la deuda operativa de producción.

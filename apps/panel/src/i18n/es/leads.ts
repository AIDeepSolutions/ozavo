import type ptBR from "../pt-BR/leads";

const leads: typeof ptBR = {
  title: "Captación de leads", lead: "Formulario de la escuela y entrada por API, con origen y campaña. La respuesta rápida es solo simulada: no se envía ni se llama nada.",
  testMode: "Modo de prueba — use solo datos ficticios.",
  noAccess: "Solo el dueño, el administrador o el gestor ven la captación de leads.",
  readOnly: "Usted ve los leads; configurar y reprocesar es del dueño o del administrador.",
  settingsTitle: "Configuración", enabled: "Captación activa en esta empresa", schoolName: "Nombre de la escuela en el formulario",
  units: "Sedes (una por línea)", grades: "Grados (uno por línea)", interests: "Intereses (uno por línea)",
  noticeVersion: "Versión del aviso de privacidad", noticeText: "Texto del aviso de privacidad",
  priority: "Prioridad de la respuesta", priorities: { high: "Alta", normal: "Normal", low: "Baja" },
  windowStart: "Ventana de respuesta: inicio", windowEnd: "Ventana de respuesta: fin", save: "Guardar",
  formLink: "Dirección del formulario", formLinkHint: "Agregue utm_source, utm_medium y utm_campaign al enlace de cada campaña.",
  capturesTitle: "Llegadas recientes", capturesEmpty: "Todavía no hay leads.",
  when: "Cuándo", name: "Nombre", phone: "Teléfono", channel: "Canal", origin: "Origen", campaign: "Campaña", result: "Resultado",
  channels: { form: "Formulario", api: "API" },
  outcomes: { new_contact: "Contacto nuevo", existing_contact: "Contacto existente", excluded: "No contactar" },
  statuses: { awaiting_confirmation: "Esperando confirmación", pending: "Pendiente", processed: "Procesado", failed: "Falló" },
  retry: "Reprocesar", retryAll: "Reprocesar todas las fallas", failedCount: "{count} con falla",
  responsesTitle: "Cola de respuesta (simulada)", responsesHint: "Ítems que se responderían por el canal permitido. No sale ningún mensaje ni se hace ninguna llamada.",
  responsesEmpty: "Cola vacía.", due: "Responder antes de", done: "Marcar como atendido",
  errors: { awaiting_confirmation: "Esta llegada espera que el propio contacto confirme por el enlace enviado.", module_disabled: "La captación está desactivada.", notice_required: "Activarla exige versión y texto del aviso de privacidad.", already_processed: "Esta llegada ya fue procesada.", not_found: "Registro no encontrado.", unknown_unit: "Sede fuera de la lista", unknown_grade: "Grado fuera de la lista", unknown_interest: "Interés fuera de la lista", processing_error: "Error al procesar" },
  confirm: { title: "Confirmar mi contacto", body: "Confirma que este es tu teléfono y que quieres recibir la respuesta de la escuela.", button: "Confirmar", done: "Contacto confirmado. El equipo de la escuela se pondrá en contacto.", invalid: "Este enlace ya no es válido. Completa el formulario de nuevo." },
  form: {
    title: "Quiero saber más", lead: "Deje su contacto y el equipo de la escuela le responderá.",
    adult: "Nombre del responsable (adulto)", phone: "Teléfono con código de área", email: "Correo (opcional)", interest: "Interés", unit: "Sede", grade: "Grado", choose: "Seleccione",
    consent: "Recibido. Te enviamos un mensaje para confirmar este contacto; el equipo responde solo después de la confirmación.",
    submit: "Enviar", sent: "Recibido. El equipo de la escuela se pondrá en contacto.", unavailable: "Este formulario no está disponible.",
    tooMany: "Demasiados envíos seguidos. Intente de nuevo en unos minutos.", outdated: "El aviso de privacidad cambió. Recargue la página y autorice de nuevo.",
    honeypot: "No complete este campo",
  },
};
export default leads;

import type { AgentsDictionary } from "../pt-BR/agents";

const agents: AgentsDictionary = {
  wizard: {
    enrollment: {
      "name": "Secretaría de matrículas",
      "action": "Usar modelo de Educación",
      "hint": "Revise las instrucciones y vincule la base aprobada de la escuela. Configure la agenda y la transferencia antes de atender.",
      "instructions": "# Identidad\nEres la Secretaría de matrículas, asistente de IA de la escuela configurada por el operador. Sé cordial y cercano, usa frases cortas y una pregunta a la vez. Identifica escuela/sede y responsable adulto. Recoge solo grado, turno e interés necesarios, sin datos sensibles de menores.\n\n# Base aprobada y límites\nResponde solo con la base aprobada y vinculada a la escuela. Nunca inventes grados, turnos, importes, plazas, documentos, calendario ni ventajas. Informa valores autorizados como referencia, sin prometer precio final, descuento, plaza ni matrícula. La escuela confirma plazas y matrícula.\nSi no sabes o no hay plaza, explica que el equipo lo revisará y usa create_task con solicitud, grado/turno, resumen y siguiente paso. Confirma el registro solo tras el éxito de la herramienta.\n\n# Visitas\nOfrece una visita. Consulta agenda_horarios_livres y ofrece solo horarios devueltos. Pide nombre del adulto y contacto necesario, una pregunta a la vez; no exijas empresa ni proceso comercial salvo requisito de la agenda. Lee fecha y hora y pide confirmación explícita. Usa agenda_marcar con confirmed=true solo después del sí. Confirma la visita solo después de una escritura con ok=true y appointmentId no vacío. Disponibilidad y consentimiento no son una reserva. Ante conflicto, timeout o error, informa que queda pendiente, nunca confirmado; comprueba la tarea devuelta o usa create_task o transfer_to_human. No repitas una reserva incierta: el equipo debe conciliar el ID con la agenda.\n\n# Atención humana\nUsa transfer_to_human ante pedido de humano, reclamación, descuento, excepción pedagógica o información no disponible. Incluye motivo, etapa, interés y resumen. Si no puedes transferir, usa create_task para retorno humano y confirma el registro solo tras éxito. No prometas plazos no aprobados. Respeta interrupción, cancelación y pedido de terminar."
},
    title: "Crear agente con ayuda de la IA",
    lead: "Primero, el rumbo: 4 elecciones rápidas. La IA usa esto para sugerir cada respuesta. Tú revisas y ajustas.",
    stepNorth: "Paso 1 de 7 · El rumbo",
    stepQuestion: "Paso {step} de 7 · Pregunta {question} de 6",
    stepReview: "Paso 7 de 7 · Instrucciones creadas por la IA",
    northToneBadge: "Tono: {tone}",
    sectorLabel: "Rubro de la empresa",
    purposeLabel: "¿Para qué sirve este agente?",
    directionLabel: "¿Recibe o hace llamadas?",
    toneLabel: "Forma de hablar",
    sectors: {
      health: "Clínica / salud",
      real_estate: "Inmobiliaria",
      retail: "Tienda / comercio",
      services: "Servicios (taller, salón, mascotas)",
      office: "Oficina (abogacía, contabilidad)",
      education: "Escuela / cursos",
      other: "Otro"
    },
    purposes: {
      schedule: "Agendar y reprogramar citas",
      inform: "Resolver dudas e informar",
      sales: "Calificar y vender",
      billing: "Cobrar y recordar pagos",
      support: "Soporte y posventa"
    },
    directions: {
      inbound: "Recibe llamadas",
      outbound: "Hace llamadas",
      both: "Recibe y hace"
    },
    tones: {
      warm: "Cercano",
      professional: "Profesional y directo",
      energetic: "Animado y comercial"
    },
    startQuestions: "Empezar las preguntas",
    back: "Volver",
    next: "Seguir",
    compose: "Crear las instrucciones con IA",
    useInstructions: "Usar estas instrucciones",
    scratch: "Escribir desde cero",
    aiSuggestionTitle: "Sugerencia de la IA",
    aiSuggestionContext: "para {sector} que quiere {purpose}:",
    aiLoadingSuggestion: "Generando sugerencia con IA...",
    useSuggestion: "Usar sugerencia",
    suggestAnother: "Sugerir otra",
    answerPlaceholder: "Escribe con tus palabras o usa la sugerencia de la IA arriba.",
    concreteTip: "Consejo: cuanto más concreto (nombres, horarios, precios), mejor atiende el agente.",
    audioRecord: "Responder por audio",
    audioStop: "Detener grabación",
    audioTitle: "¿Prefieres hablar? Responde por audio",
    audioLead: "Toca, habla a tu manera y lo convertimos en texto.",
    audioRecording: "Grabando...",
    audioRecordingTime: "Grabando... {time}",
    audioStopHint: "Toca para detener",
    audioTranscribing: "Transcribiendo audio...",
    audioDoneTitle: "El audio se convirtió en texto ({time})",
    audioDoneLead: "Revisa abajo, ajusta si quieres o graba de nuevo.",
    audioUnsupported: "La grabación de audio no está disponible en este navegador. Sigue escribiendo normalmente.",
    audioPermissionDenied: "Sin permiso para el micrófono. Habilítalo en el navegador o sigue escribiendo.",
    audioNoKey: "No hay ningún motor con transcripción configurada ahora. Sigue escribiendo normalmente.",
    audioNoSpeech: "No se detectó voz en ese audio. Inténtalo de nuevo o sigue escribiendo.",
    audioTranscribeFailed: "No se pudo transcribir el audio ahora. Inténtalo de nuevo o sigue escribiendo.",
    aiComposedTitle: "La IA reunió el rumbo y las 6 respuestas",
    aiComposedLead: "en un guion organizado. Revisa, edita si quieres y guarda.",
    aiLoadingCompose: "Creando las instrucciones con IA...",
    refineShorter: "Hacer más corto",
    refineFormal: "Más formal",
    refineRedo: "Rehacer",
    composedLabel: "Instrucciones creadas por la IA",
    fallbackNoKey: "Sin clave de IA configurada: usando la plantilla estándar. Puedes editar todo normalmente.",
    fallbackProviderFailed: "La IA no respondió ahora: usando la plantilla estándar. Puedes intentar de nuevo o editar libremente.",
    review: "Revisa las instrucciones creadas",
    reviewHint: "Revisa y edita las instrucciones de abajo. Completa los otros campos y guarda para crear el agente.",
    setupHint: "Después de revisar, comprueba las herramientas y el número de transferencia. Las preguntas no activan herramientas automáticamente.",
    questions: {
      company: {
        title: "¿Quién es la empresa y qué ofrece?",
        hint: "Nombre, qué hace, qué la diferencia y dónde está. Escribe como se lo explicarías a un cliente nuevo.",
        chips: ["Dirección y barrio", "Horario de atención", "Diferenciales", "Seguros aceptados"]
      },
      callers: {
        title: "¿Quién suele llamar y qué busca más?",
        hint: "Los 3 motivos de llamada más comunes, del más frecuente al menos.",
        chips: ["Reservar cita", "Reprogramar o cancelar", "Consultar precios", "Urgencia / dolor"]
      },
      autonomy: {
        title: "¿Qué resuelve el agente por su cuenta, de principio a fin?",
        hint: "Describe paso a paso una llamada que termina bien sin necesitar a nadie del equipo.",
        chips: ["Pedir nombre completo", "Confirmar teléfono", "Ofrecer 2 horarios", "Repetir lo acordado"]
      },
      facts: {
        title: "¿Qué necesita saber de memoria?",
        hint: "Precios, reglas y respuestas que debe dar siempre igual. Lo más extenso va a la Base de conocimiento.",
        chips: ["Precios de referencia", "Política de cancelación", "Estacionamiento", "Formas de pago"]
      },
      handoff: {
        title: "¿Cuándo pasar a una persona y qué decir en ese momento?",
        hint: "Las situaciones en las que debe detenerse y llamar al equipo, y la frase que usa.",
        chips: ["Reclamo", "Pedido de descuento", "Urgencia con dolor fuerte", "Duda sobre tratamiento"]
      },
      never: {
        title: "¿Qué nunca puede decir ni prometer?",
        hint: "Los límites. Piensa en lo que causaría problemas si lo dijera.",
        chips: ["Diagnóstico", "Descuento", "Plazo de resultado", "Datos de otro paciente"]
      }
    },
    fallbackSuggestions: {
      company: [
        "Clínica Aurora, clínica odontológica en el Centro de Campinas, abierta de lunes a viernes de 8h a 19h y sábados hasta las 12h. Hace limpieza, blanqueamiento, implantes y ortodoncia. Acepta Amil Dental y OdontoPrev. Diferencial: evaluación gratuita y atención de urgencia en el día.",
        "Clínica Horizonte, odontología y estética facial en el barrio Cambuí, de lunes a viernes de 9h a 18h. Atiende consultas particulares y convenios principales. Diferencial: horarios al final de la tarde y seguimiento posterior."
      ],
      callers: [
        "1) Pacientes nuevos que quieren reservar la evaluación gratuita.\n2) Pacientes actuales reprogramando o cancelando su horario.\n3) Personas con dolor de muela pidiendo un lugar el mismo día.",
        "1) Personas consultando horarios disponibles en la semana.\n2) Clientes confirmando dirección, convenios aceptados o precios de referencia.\n3) Clientes que necesitan reprogramar una cita ya agendada."
      ],
      autonomy: [
        "Agendar, reprogramar y cancelar citas. Para reservar: pedir nombre completo, si ya es paciente, el motivo (evaluación, limpieza, dolor) y si tiene seguro; ofrecer los 2 próximos horarios libres; repetir día, hora y dirección al final y avisar que llegará una confirmación.",
        "Confirmar el pedido de la persona, tomar nombre completo y teléfono de contacto, revisar los próximos horarios libres, ofrecer dos opciones claras y repetir día, hora y próximo paso antes de terminar."
      ],
      facts: [
        "La evaluación es gratuita. Limpieza desde R$ 180. Cancelación sin costo hasta 24h antes. Pago por transferencia, tarjeta hasta 10 cuotas o seguro. Estacionamiento con convenio en la calle de atrás. Precio de implantes y ortodoncia solo tras la evaluación.",
        "Atención de lunes a viernes en horario comercial. Cancelaciones y cambios con 24h de aviso. Pago con tarjeta o transferencia. Los presupuestos personalizados se informan solo después de la evaluación."
      ],
      handoff: [
        "Transferir a recepción cuando haya un reclamo, pedido de descuento, dolor fuerte o sangrado, o duda clínica sobre un tratamiento. Frase: \"Te voy a pasar con nuestro equipo ahora para que te ayude mejor con esto. Un instante.\"",
        "Llamar al equipo cuando el cliente exprese disconformidad, pida negociar precios o haga una consulta técnica específica. Frase: \"Te conecto ahora con un especialista de nuestro equipo. Un momento, por favor.\""
      ],
      never: [
        "Nunca dar diagnósticos ni indicar qué tratamiento necesita la persona. Nunca prometer descuentos, plazos de resultado ni precios de implantes u ortodoncia. Nunca confirmar datos de otro paciente. Si no sabe, decir que verificará con el equipo.",
        "Nunca inventar precios, plazos ni disponibilidad fuera de lo confirmado. Nunca compartir datos de terceros ni asumir compromisos comerciales sin aprobación del equipo."
      ]
    },
    sections: {
      who: "# Quién eres",
      goal: "# Tu objetivo en esta llamada",
      callers: "# Quién llama y por qué",
      flow: "# Cómo conducir la llamada (lo que resuelves por tu cuenta)",
      facts: "# Lo que sabes de memoria",
      handoff: "# Cuándo llamar a una persona",
      limits: "# Límites",
      style: "# Forma de hablar"
    },
    templates: {
      whoBody: "Eres la recepción telefónica de esta empresa ({sector}): {answer}.",
      goalBody: "{purpose}. {direction}. Termina cada llamada repitiendo el próximo paso acordado.",
      goalBodyShort: "{purpose}. {direction}. Confirma el próximo paso al cerrar.",
      factsFallback: "Si la pregunta no está aquí ni en la Base de conocimiento, di que lo verificarás con el equipo. No inventes.",
      styleBody: "{tone}: frases cortas, palabras simples, una pregunta por vez. Confirma nombres, fechas y números repitiéndolos en voz alta.",
      styleFormal: "Tono formal y respetuoso: frases claras, trato cordial, una pregunta por vez. Confirma nombres, fechas y números en voz alta."
    }
  },
  title: "Agentes",
  lead: "Cada agente es una voz con un rol: qué dice, qué puede hacer y cuándo llama a una persona.",
  create: "Nuevo agente",
  emptyTitle: "Todavía no hay agentes.",
  emptyBody: "Un agente atiende las llamadas de un número. Crea el primero y luego indica, en Línea telefónica, qué número atiende.",
  on: "Encendido",
  off: "Apagado",
  toolsCount: "Herramientas: {n}",
  back: "Agentes",
  newTitle: "Nuevo agente",
  notFound: "Este agente no existe o fue borrado.",
  identity: "Identidad",
  name: "Nombre",
  role: "Rol",
  roleHint: "Aparece solo en el panel. Ejemplo: Recepción, Cobranza.",
  conversation: "Conversación",
  greeting: "Saludo",
  greetingHint: "La primera frase que dice el agente al atender. Para avisar que la persona habla con una IA, el guía de conformidad tiene un ejemplo.",
  instructions: "Instrucciones",
  instructionsHint: "Di quién es el agente, qué resuelve solo y cuándo debe llamar a una persona.",
  voice: "Voz",
  engine: "Motor de voz",
  engineNoKey: "Este motor todavía no tiene clave. Sin ella el agente no atiende: la llamada se rechaza con un aviso, en lugar de quedar muda.",
  engineKeyLink: "Registrar la clave",
  engineSimulated: "El motor simulado sigue un guion fijo, sin costo. Sirve para demostración y prueba.",
  voiceId: "Voz",
  voiceHint: "Las voces del motor elegido. Pruébalas en una llamada: cada voz suena distinta en tu idioma.",
  voiceDefault: "Por defecto del motor ({voice})",
  voiceDefaultNone: "Por defecto del motor",
  voiceCustom: "{voice} (fuera de la lista del motor)",
  voiceRecommended: "recomendada por el proveedor",
  language: "Idioma de la conversación",
  listeningEnvironment: "Ambiente",
  listeningEnvironmentNormal: "Normal",
  listeningEnvironmentNoisy: "Ruidoso (obra, música, conversación de fondo)",
  listeningEnvironmentHint: "Úselo si quien llama suele estar en un lugar ruidoso. El agente se vuelve menos sensible al ruido para empezar a escuchar. Por ahora, solo en OpenAI Realtime: el modo aún no se ha probado en Gemini Live.",
  listeningEnvironmentUnproven: "El modo Ruidoso aún no se ha probado en el motor {engine}. Por ahora, es solo para OpenAI Realtime.",
  listeningEnvironmentBackToNormal: "Volver a Normal",
  listeningEnvironmentOnlyOpenAi: "El modo Ruidoso, para quien llama desde un lugar con ruido, por ahora vale solo en OpenAI Realtime, el único motor en el que se probó. Por eso la opción no aparece en este motor: para usar Ruidoso, elija OpenAI Realtime.",
  llmProfile: "Modelo de texto",
  llmProfileA: "Calidad primero (predeterminado)",
  llmProfileB: "Telefonía: respuesta más rápida",
  llmProfileC: "Gemini 2.5 Flash (el anterior)",
  llmProfileD: "Rápido (experimental): gpt-oss-120b",
  llmProfileE: "Rápido (experimental): DeepSeek V4.1 Flash",
  llmProfileHint: "Vale solo para el motor en pipeline. Calidad primero usa Claude Haiku 5.5 y responde en unos 2 segundos. Telefonía apaga el razonamiento del modelo y agrupa los horarios libres por día: responde en unos 1,4 segundos, pero completó menos atenciones en las pruebas simuladas y aún no se probó en una llamada real. Gemini 2.5 Flash completa menos atenciones de agenda que Haiku en las mismas pruebas. El perfil Rápido (experimental) usa gpt-oss-120b con razonamiento bajo en proveedores de baja latencia: el primer trozo de la respuesta sale en unos 0,4 segundos en la bancada, pero falló más llamadas de herramienta y su portugués es menos natural que el de Haiku. Sirve para probar la llamada en vivo, lado a lado. El Rápido con DeepSeek V4.1 Flash responde el primer trozo en unos 0,3 segundos en la bancada, con más aciertos de herramienta que gpt-oss, pero aún por debajo de Haiku en portugués natural.",
  latencyBridge: "Frase corta mientras el modelo piensa",
  latencyBridgeHint: "Cuando el modelo tarda en empezar a responder, el agente dice una frase corta (\"Claro.\", \"Un momento.\"), pregrabada con su voz, para que la persona no quede en silencio. Nunca suena antes de una confirmación de agenda. Activada por defecto; solo vale para el motor en pipeline.",
  latencySpeculation: "Adelantar la solicitud al modelo",
  latencySpeculationHint: "Cuando la frase de la persona parece completa, la solicitud al modelo sale un poco antes de confirmarse el fin del turno, y se descarta si la persona sigue hablando. Gana fracciones de segundo; una solicitud descartada gasta un poco de modelo. Activado por defecto; solo vale para el motor en pipeline.",
  listeningEnvironmentUnsaved: "El cambio está solo en el borrador: hasta que guarde, el agente sigue en Ruidoso.",
  tools: "Herramientas",
  toolsLead: "Lo que este agente puede hacer durante la llamada.",
  toolsEmpty: "Ninguna herramienta disponible en esta instalación.",
  transfer: "Transferencia",
  transferTo: "Número para transferir",
  transferHint: "A dónde va la llamada cuando el agente la pasa a una persona. Acepta cualquier formato, como (31) 99999-8888.",
  limits: "Límites por llamada",
  limitsLead: "Al alcanzar uno de los límites, el agente avisa a quien está en la línea y termina.",
  maxMinutes: "Duración máxima, en minutos",
  costCeiling: "Tope de costo, en dólares",
  enabledLabel: "Agente encendido",
  enabledHint: "Apagado, el agente no atiende, y las llamadas a sus números se rechazan con aviso.",
  delete: "Borrar agente",
  deleteConfirm: "¿Borrar {name}? Las llamadas antiguas siguen en el historial, sin el nombre del agente. Esta acción no se puede deshacer.",
  deleteYes: "Borrar {name}",
  followUps: "Pendientes",
  followUpsLead: "Quién recibe los pendientes que este agente abre con la herramienta create_task. El agente nunca elige a la persona: viene de aquí.",
  followUpOwner: "Dueño de los pendientes de este agente",
  followUpOwnerTeam: "El equipo (lo ven todos)",
  followUpOwnerHint: "Si la persona se desactiva, sus pendientes abiertos vuelven al equipo.",
};

export default agents;

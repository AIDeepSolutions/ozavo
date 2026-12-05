/**
 * A agenda vista pela ligação.
 *
 * O conector com o CRM da casa ainda não existe neste repositório: a decisão
 * [`0001`](../../../../docs/decisions/0001-fronteira-com-o-deskcomm.md) deixa o conector para depois, e o
 * [`ROADMAP.md`](../../../../ROADMAP.md) o lista como trabalho futuro, sem data. Para as ferramentas de agenda
 * não ficarem presas nisso, elas falam com esta interface e recebem um cliente de fora
 * (`ToolDeps.agenda`): em produção, quem liga a central injeta o cliente do CRM; no teste, um CRM simulado.
 *
 * O que foi medido no DeskcommCRM (`main`, 14/11/2026) e que o cliente de verdade precisa falar:
 *
 * - `GET /api/v1/agenda/horarios-livres?event_type_id=&de=&ate=[&duracao_minutos=]`
 *   devolve `{ data: { slots: [{ inicio, fim }], fuso_da_regra, ... } }`.
 * - `POST /api/v1/agenda/agendamentos` recebe `{ event_type_id, starts_at, ... }` e devolve `201`.
 * - `PATCH /api/v1/agenda/agendamentos` recebe `{ id, starts_at, ... }` e devolve `200`.
 *
 * As três rotas usam `Authorization: Bearer dsk_…`. Duas ressalvas medidas, e que ficam declaradas
 * no PR: a leitura usa `requireRole("viewer")`, que hoje só aceita sessão de navegador (token de
 * servidor cai em 401), e o tipo de atendimento é um UUID do CRM — quem administra a central informa
 * esse id nas instruções do agente, porque o CRM não publica uma rota de tipos de atendimento para
 * integração.
 *
 * Esse cliente do DeskcommCRM continua não existindo. Existem os conectores plugáveis por empresa,
 * escolhidos em Configurações > Integrações (configuração `agenda.connector`): o Cal.com, por chave
 * de API (`agenda-calcom.ts`), e o Google Agenda, por OAuth (`agenda-google.ts`). Quem escolhe qual
 * usar numa ligação é `agenda-settings.ts`.
 */

/** Um horário que a agenda oferece. Instantes em ISO 8601, com fuso. */
export interface AgendaSlot {
  startsAt: string;
  endsAt: string;
}

/** O compromisso que a agenda gravou. */
export interface AgendaAppointment {
  id: string;
  startsAt: string;
}

/** O que a consulta devolve: os horários e o fuso em que a regra da agenda vale. */
export interface AgendaFreeSlots {
  timezone: string;
  slots: AgendaSlot[];
}

export interface FreeSlotsRequest {
  serviceType: string;
  /** Começo da janela, em ISO 8601 com fuso. */
  from: string;
  /** Fim da janela, em ISO 8601 com fuso. */
  to: string;
  durationMinutes?: number;
  callId: string;
}

export interface BookRequest {
  serviceType: string;
  startsAt: string;
  callId: string;
  /** O nome que a pessoa disse, quando disse. A agenda que exige nome recebe um genérico sem ele. */
  attendeeName?: string;
  /** O e-mail que a pessoa deu por escrito, já validado pela ferramenta. A ligação nunca o pede por voz. */
  attendeeEmail?: string;
  /** O telefone da ligação, em E.164. Nunca vem do modelo. */
  attendeePhone?: string;
  /** A empresa da pessoa, como ela disse. */
  company?: string;
  /** O processo que a pessoa quer melhorar, como ela disse. */
  process?: string;
  /** Observação livre que a pessoa pediu para registrar. */
  notes?: string;
}

/** Um dado da reserva que a agenda exige e que o modelo pode perguntar à pessoa. */
export type AgendaBookingField = "name" | "email" | "company" | "process";

/**
 * A agenda recusou a reserva por causa de um dado da pessoa: faltou (`missing`, o tipo de atendimento o
 * exige) ou veio num formato que ela não aceita (`invalid`, e-mail que não recebe mensagem). Nada foi marcado;
 * a ferramenta devolve ao modelo o que perguntar de novo, em vez de dizer que a agenda não respondeu.
 */
export class AgendaBookingFieldProblem extends Error {
  constructor(
    readonly field: AgendaBookingField,
    readonly kind: "missing" | "invalid",
  ) {
    super(`The agenda refused the booking: ${field} is ${kind}`);
  }
}

/**
 * O horário já estava ocupado quando a agenda conferiu, antes de gravar: nada foi escrito. A ferramenta
 * oferece outro horário em vez de abrir pendência; pendência é só para escrita que pode ter acontecido.
 */
export class AgendaSlotTaken extends Error {
  constructor() {
    super("The agenda slot was taken before the booking was written");
  }
}

/**
 * A escrita esperou a vez por mais tempo que o prazo (outra reserva desta empresa e agenda segurando a trava, ou o
 * teto de reservas simultâneas do processo cheio com as de outras empresas): nada foi enviado à agenda. A ferramenta diz isso em voz alta e não abre pendência; pendência é só para escrita que pode ter acontecido.
 */
export class AgendaLockBusy extends Error {
  constructor(options?: { cause?: unknown }) {
    super("The agenda lock was busy for longer than the lock timeout; nothing was written", options);
    this.name = "AgendaLockBusy";
  }
}

/**
 * O tipo de atendimento pedido não existe na agenda da empresa: nada foi consultado nem gravado. Não é falha da agenda;
 * a ferramenta devolve ao modelo os nomes cadastrados (`AgendaClient.services`) para ele chamar de novo com o certo.
 */
export class AgendaServiceUnknown extends Error {
  constructor(readonly serviceType: string) {
    super(`Unknown service type ${JSON.stringify(serviceType)}`);
    this.name = "AgendaServiceUnknown";
  }
}

/** Um tipo de atendimento que a agenda conhece, para o agente usar o nome certo. */
export interface AgendaService {
  name: string;
}

export interface RescheduleRequest {
  appointmentId: string;
  startsAt: string;
  callId: string;
}

export interface CancelRequest {
  appointmentId: string;
  callId: string;
}

/**
 * O contrato da agenda. Quem implementa fala com o CRM; as ferramentas não sabem de HTTP,
 * de rota nem de token.
 */
export interface AgendaClient {
  /** O fuso em que a regra da agenda vale, quando o conector o conhece sem consultar (a trava de autorização o usa para ler a hora de um instante em UTC). */
  timezone?: string;
  freeSlots(request: FreeSlotsRequest): Promise<AgendaFreeSlots>;
  book(request: BookRequest): Promise<AgendaAppointment>;
  reschedule(request: RescheduleRequest): Promise<AgendaAppointment>;
  /** Desmarca o compromisso. Opcional: conector que não sabe cancelar não declara, e a ferramenta diz isso. */
  cancel?(request: CancelRequest): Promise<void>;
  /** Os tipos de atendimento cadastrados, quando o conector os conhece. */
  services?(): AgendaService[];
}

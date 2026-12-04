import { describe, expect, it, vi } from "vitest";
import { contextoDaAgenda, crmSimulado } from "../../test/agenda";
import { AgendaBookingFieldProblem, AgendaSlotTaken } from "../connectors/agenda";
import { createCalcomAgenda } from "../connectors/agenda-calcom";
import { agendaFromSettings } from "../connectors/agenda-settings";
import { toolCalledArgs } from "../run-tool";
import { createAgendaMarcar } from "./agenda_marcar";
import { createFollowUp, encryptSecret } from "@ozavo/core";
import type * as Core from "@ozavo/core";

vi.mock("@ozavo/core", async (original) => ({
  ...await original<typeof Core>(),
  createFollowUp: vi.fn(async () => ({ id: "pending-1", taskId: "task-1", ownerUserId: null })),
}));

const ESCOLHIDO = "2026-11-18T14:00:00-03:00";

describe("agenda_marcar", () => {
  it("com a confirmação da pessoa, grava uma vez o horário escolhido", async () => {
    const crm = crmSimulado();
    const ctx = contextoDaAgenda();

    const result = await createAgendaMarcar({ agenda: crm }).run({ service_type: "Consulta", starts_at: ESCOLHIDO, confirmed: true }, ctx);

    expect(result).toMatchObject({ ok: true, data: { appointmentId: "agendamento-1", startsAt: ESCOLHIDO } });
    expect(result.message).toContain("marcado");
    // O telefone vem da ligação, nunca do modelo.
    expect(crm.pedidos.marcacoes).toEqual([{ serviceType: "Consulta", startsAt: ESCOLHIDO, callId: "call-1", attendeePhone: "+5511988887777" }]);
    expect(ctx.said).toEqual(["Um instante, estou marcando."]);
  });

  it.each(["", "   "])("resposta de escrita sem ID válido (%j) vira pendência humana, nunca confirmado", async (id) => {
    const crm = crmSimulado();
    crm.book = async () => ({ id, startsAt: ESCOLHIDO });
    vi.mocked(createFollowUp).mockClear();
    const result = await createAgendaMarcar({ agenda: crm }).run({ service_type: "Visita", starts_at: ESCOLHIDO, confirmed: true }, contextoDaAgenda());
    expect(result).toMatchObject({ ok: false, data: { followUpId: "pending-1" } });
    expect(result.message).toContain("NÃO diga que está marcado");
    expect(createFollowUp).toHaveBeenCalledOnce();
  });

  it("timeout cria tarefa humana para reconciliar, sem repetir a reserva", async () => {
    const crm = crmSimulado();
    crm.foraDoAr("timeout");
    vi.mocked(createFollowUp).mockClear();
    const result = await createAgendaMarcar({ agenda: crm }).run({ service_type: "Visita", starts_at: ESCOLHIDO, confirmed: true }, contextoDaAgenda());
    expect(result).toMatchObject({ ok: false, data: { followUpId: "pending-1", taskId: "task-1" } });
    expect(crm.pedidos.marcacoes).toHaveLength(1);
    expect(createFollowUp).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ callId: "call-1", agentId: "agent-1", details: expect.stringContaining("não repita") }), expect.any(Date));
  });

  it("horário ocupado antes de gravar não cria pendência e manda oferecer outro horário (R2)", async () => {
    const crm = crmSimulado();
    crm.book = async () => { throw new AgendaSlotTaken(); };
    vi.mocked(createFollowUp).mockClear();
    const result = await createAgendaMarcar({ agenda: crm }).run({ service_type: "Visita", starts_at: ESCOLHIDO, confirmed: true }, contextoDaAgenda());
    expect(result).toMatchObject({ ok: false, noEffect: true });
    expect(result.message).toContain("acabou de ser ocupado");
    expect(result.message).toContain("agenda_horarios_livres");
    expect(result.data).toBeUndefined();
    expect(createFollowUp).not.toHaveBeenCalled();
  });

  it("erro depois do POST segue criando pendência (escrita incerta, R2)", async () => {
    const crm = crmSimulado();
    crm.book = async () => { throw new Error("Google answered HTTP 503"); };
    vi.mocked(createFollowUp).mockClear();
    const result = await createAgendaMarcar({ agenda: crm }).run({ service_type: "Visita", starts_at: ESCOLHIDO, confirmed: true }, contextoDaAgenda());
    expect(result).toMatchObject({ ok: false, data: { followUpId: "pending-1" } });
    expect(result.noEffect).toBeUndefined();
    expect(createFollowUp).toHaveBeenCalledOnce();
  });

  it("se a pendência também falha, não afirma que ficou registrada", async () => {
    vi.mocked(createFollowUp).mockRejectedValueOnce(new Error("database unavailable"));
    const crm = crmSimulado();
    crm.foraDoAr("timeout");
    const result = await createAgendaMarcar({ agenda: crm }).run({ service_type: "Visita", starts_at: ESCOLHIDO, confirmed: true }, contextoDaAgenda());
    expect(result.ok).toBe(false);
    expect(result.message).toContain("Não foi possível registrar a pendência");
    expect(result.diagnostic).toContain("database unavailable");
    expect(result.data).toBeUndefined();
  });

  it("aguarda a escrita com ID antes de devolver sucesso", async () => {
    const crm = crmSimulado();
    let finish!: (value: { id: string; startsAt: string }) => void;
    crm.book = () => new Promise((resolve) => { finish = resolve; });
    let completed = false;
    const pending = createAgendaMarcar({ agenda: crm }).run({ service_type: "Visita", starts_at: ESCOLHIDO, confirmed: true }, contextoDaAgenda()).then((result) => { completed = true; return result; });
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    expect(completed).toBe(false);
    finish({ id: "visit-1", startsAt: ESCOLHIDO });
    expect(await pending).toMatchObject({ ok: true, data: { appointmentId: "visit-1" } });
  });

  it("sem a confirmação em voz alta, não escreve nada e pede a confirmação", async () => {
    const crm = crmSimulado();
    const result = await createAgendaMarcar({ agenda: crm }).run({ service_type: "Consulta", starts_at: ESCOLHIDO, confirmed: false }, contextoDaAgenda());

    expect(result.ok).toBe(false);
    expect(result.message).toContain("falta a confirmação");
    // Recusa antes de chamar a agenda: a vaga do teto por ligação volta.
    expect(result.noEffect).toBe(true);
    expect(result.message).toContain("confirmed=true");
    expect(crm.pedidos.marcacoes).toEqual([]);
    expect(crm.compromissos.size).toBe(0);
  });

  it("horário que já passou recusa sem escrever", async () => {
    const crm = crmSimulado();
    const result = await createAgendaMarcar({ agenda: crm }).run({ service_type: "Consulta", starts_at: "2026-11-17T09:00:00-03:00", confirmed: true }, contextoDaAgenda());

    expect(result.ok).toBe(false);
    expect(result.message).toContain("já passou");
    // Recusa antes de chamar a agenda: a vaga do teto por ligação volta.
    expect(result.noEffect).toBe(true);
    expect(crm.pedidos.marcacoes).toEqual([]);
  });

  it("sem agenda ligada, recusa em voz alta mesmo com a confirmação", async () => {
    const result = await createAgendaMarcar().run({ service_type: "Consulta", starts_at: ESCOLHIDO, confirmed: true }, contextoDaAgenda());

    expect(result.ok).toBe(false);
    expect(result.message).toContain("não está ligada");
    // Recusa antes de chamar a agenda: a vaga do teto por ligação volta.
    expect(result.noEffect).toBe(true);
    expect(result.message).toContain("create_task");
  });

  it("CRM fora do ar vira recusa falada, sem exceção, e não promete horário marcado", async () => {
    const crm = crmSimulado();
    crm.foraDoAr();

    const result = await createAgendaMarcar({ agenda: crm }).run({ service_type: "Consulta", starts_at: ESCOLHIDO, confirmed: true }, contextoDaAgenda());

    expect(result.ok).toBe(false);
    expect(result.message).toContain("não respondeu");
    expect(result.message).toContain("NÃO diga que está marcado");
    // O CRM pode ter marcado antes de falhar: na dúvida, a vaga fica gasta.
    expect(result.noEffect).toBeUndefined();
    expect(crm.compromissos.size).toBe(0);
  });

  it("manda à agenda o nome, o e-mail, a empresa e o processo que a pessoa deu, junto com o telefone da ligação", async () => {
    const crm = crmSimulado();
    const result = await createAgendaMarcar({ agenda: crm }).run(
      { service_type: "Consulta", starts_at: ESCOLHIDO, confirmed: true, name: "Ana Souza", company: "Padaria Pão Quente", email: "ana.souza@paoquente.com.br", process: "Cobrança dos clientes inadimplentes", notes: "Prefere de manhã" },
      contextoDaAgenda(),
    );

    expect(result.ok).toBe(true);
    expect(crm.pedidos.marcacoes).toEqual([
      {
        serviceType: "Consulta",
        startsAt: ESCOLHIDO,
        callId: "call-1",
        attendeePhone: "+5511988887777",
        attendeeName: "Ana Souza",
        attendeeEmail: "ana.souza@paoquente.com.br",
        company: "Padaria Pão Quente",
        process: "Cobrança dos clientes inadimplentes",
        notes: "Prefere de manhã",
      },
    ]);
  });

  it("campo vazio é o mesmo que ausente: não vai para a agenda", async () => {
    const crm = crmSimulado();
    await createAgendaMarcar({ agenda: crm }).run({ service_type: "Consulta", starts_at: ESCOLHIDO, confirmed: true, name: "", email: "", company: "", process: "" }, contextoDaAgenda());

    expect(crm.pedidos.marcacoes).toEqual([{ serviceType: "Consulta", startsAt: ESCOLHIDO, callId: "call-1", attendeePhone: "+5511988887777" }]);
  });

  it("e-mail que não é e-mail fica de fora, sem pedir de novo por voz: a reserva segue com o telefone da ligação", async () => {
    const crm = crmSimulado();
    const result = await createAgendaMarcar({ agenda: crm }).run({ service_type: "Consulta", starts_at: ESCOLHIDO, confirmed: true, email: "ana arroba paoquente" }, contextoDaAgenda());

    expect(result).toMatchObject({ ok: true });
    expect(result.message).not.toContain("soletr");
    expect(crm.pedidos.marcacoes).toEqual([{ serviceType: "Consulta", startsAt: ESCOLHIDO, callId: "call-1", attendeePhone: "+5511988887777" }]);
  });

  it("a agenda que exige um dado que faltou devolve ao modelo o que perguntar, sem dizer que está marcado nem que caiu", async () => {
    const crm = crmSimulado();
    crm.book = async () => {
      throw new AgendaBookingFieldProblem("company", "missing");
    };
    const result = await createAgendaMarcar({ agenda: crm }).run({ service_type: "Consulta", starts_at: ESCOLHIDO, confirmed: true }, contextoDaAgenda());

    expect(result).toMatchObject({ ok: false, noEffect: true });
    expect(result.message).toContain("a empresa dela");
    expect(result.message).toContain("NÃO diga que está marcado");
    expect(result.message).not.toContain("não respondeu");
  });

  it("o texto da ferramenta manda perguntar uma coisa por vez, na ordem, e nunca pedir e-mail por voz", () => {
    const tool = createAgendaMarcar();
    const text = tool.description;

    expect(text.indexOf("o nome")).toBeLessThan(text.indexOf("a empresa"));
    expect(text.indexOf("a empresa")).toBeLessThan(text.indexOf("o processo"));
    expect(text).toContain("UMA coisa por vez");
    expect(text).toContain("NÃO peça e-mail por voz");
    expect(text).not.toContain("soletr");
    // Todos opcionais: agenda que não exige nada (Google, Cal sem campo obrigatório) continua marcando como antes.
    expect(tool.parameters).toMatchObject({ required: ["service_type", "starts_at", "confirmed"] });
  });

  describe("reserva sem e-mail da pessoa no Cal.com", () => {
    const semTelefone = () => {
      const ctx = contextoDaAgenda();
      const one = (async (sql: string) => (sql.includes("as phone from calls") ? { phone: null } : ctx.q.one(sql))) as typeof ctx.q.one;
      return { ...ctx, q: { ...ctx.q, one } };
    };
    const calcom = (answers: Array<{ status: number; body: unknown } | Error>) => {
      const seen: unknown[] = [];
      const fetch = (async (_url: string, init: { body?: string }) => {
        seen.push(init.body ? JSON.parse(init.body) : undefined);
        const answer = answers.shift() ?? { status: 500, body: {} };
        if (answer instanceof Error) throw answer;
        return new Response(JSON.stringify(answer.body), { status: answer.status });
      }) as unknown as typeof globalThis.fetch;
      return { seen, net: { fetch, lookup: async () => ["93.184.216.34"] } };
    };
    const base = { apiKey: "cal_live_teste", timezone: "America/Sao_Paulo", services: [{ name: "Visita", eventTypeId: 7 }] };
    const fallbackEmail = "reservas@ozavo.test";
    const emailObrigatorio = { status: 400, body: { status: "error", error: { message: "responses - {email}error_required_field" } } };
    const aceita = { status: 201, body: { status: "success", data: { uid: "bk_web", start: "2026-11-18T17:00:00.000Z" } } };
    const pedido = { service_type: "Visita", starts_at: ESCOLHIDO, confirmed: true, name: "Carla Teste", notes: "Prefere de manhã" };

    it("tenta primeiro o telefone e, se o Cal.com exigir e-mail, marca com telefone e e-mail técnico", async () => {
      const { seen, net } = calcom([emailObrigatorio, aceita]);
      const agenda = createCalcomAgenda({ ...base, fallbackEmail }, net);
      const result = await createAgendaMarcar({ agenda }).run(pedido, contextoDaAgenda());

      expect(result).toMatchObject({ ok: true, data: { appointmentId: "bk_web" } });
      expect(seen).toHaveLength(2);
      expect(seen[0]).toMatchObject({ attendee: { phoneNumber: "+5511988887777" }, bookingFieldsResponses: { notes: "Prefere de manhã" } });
      expect(seen[0]).not.toHaveProperty("attendee.email");
      expect(seen[1]).toMatchObject({
        start: "2026-11-18T17:00:00.000Z",
        eventTypeId: 7,
        attendee: { name: "Carla Teste", phoneNumber: "+5511988887777", email: fallbackEmail },
        bookingFieldsResponses: { notes: expect.stringContaining("Nome: Carla Teste. Telefone: +5511988887777. Prefere de manhã") },
      });
      expect(seen[1]).not.toMatchObject({ bookingFieldsResponses: { notes: expect.stringContaining("ligação sem número") } });
    });

    it.each([
      { caso: "sem e-mail técnico", email: undefined, respostas: [emailObrigatorio], tentativas: 1 },
      { caso: "quando a segunda tentativa também exige e-mail", email: fallbackEmail, respostas: [emailObrigatorio, emailObrigatorio], tentativas: 2 },
    ])("$caso, oferece anotar o pedido e nunca pede e-mail por voz", async ({ email, respostas, tentativas }) => {
      const { seen, net } = calcom(respostas);
      const agenda = createCalcomAgenda(email ? { ...base, fallbackEmail: email } : base, net);
      const result = await createAgendaMarcar({ agenda }).run(pedido, contextoDaAgenda());

      expect(seen).toHaveLength(tentativas);
      expect(result).toMatchObject({ ok: false, noEffect: true });
      expect(result.message).toContain("NÃO peça o e-mail");
      expect(result.message).toContain("create_task");
    });

    it.each([
      { caso: "timeout", resposta: new DOMException("Tempo esgotado", "TimeoutError") },
      { caso: "HTTP 503", resposta: { ...emailObrigatorio, status: 503 } },
      { caso: "resposta de sucesso sem ID", resposta: { status: 201, body: { status: "success", data: {} } } },
      { caso: "resposta truncada", resposta: { status: 400, body: { ...emailObrigatorio.body, padding: "x".repeat(256 * 1024) } } },
      { caso: "recusa por e-mail inválido", resposta: { status: 400, body: { error: { message: "responses - {email}email_validation_error" } } } },
      { caso: "recusa por falta da empresa", resposta: { status: 400, body: { error: { message: "responses - {empresa}error_required_field" } } } },
    ])("$caso não repete a reserva mesmo com e-mail técnico", async ({ resposta }) => {
      const { seen, net } = calcom([resposta, aceita]);
      const agenda = createCalcomAgenda({ ...base, fallbackEmail }, net);
      const result = await createAgendaMarcar({ agenda }).run(pedido, contextoDaAgenda());

      expect(result.ok).toBe(false);
      expect(seen).toHaveLength(1);
    });

    it("agendaFromSettings repassa o e-mail técnico da empresa à reserva", async () => {
      const { seen, net } = calcom([aceita]);
      const secretKey = Buffer.alloc(32, 7);
      const { apiKey, ...schedule } = base;
      const stored = { ...schedule, type: "calcom", apiKeyEnc: encryptSecret(apiKey, secretKey), fallbackEmail };
      const q = { ...contextoDaAgenda().q, one: async <T,>(): Promise<T> => ({ value: stored }) as T };
      const agenda = await agendaFromSettings(q, secretKey, net);

      expect(agenda).not.toBeNull();
      await expect(agenda?.book({ serviceType: "Visita", startsAt: ESCOLHIDO, callId: "call-1" })).resolves.toMatchObject({ id: "bk_web" });
      expect(seen[0]).toMatchObject({ attendee: { email: fallbackEmail } });
    });

    it("com o e-mail técnico da empresa, marca com ele e põe o nome nas notas", async () => {
      const { seen, net } = calcom([aceita]);
      const agenda = createCalcomAgenda({ ...base, fallbackEmail: "reservas@ozavo.test" }, net);
      const result = await createAgendaMarcar({ agenda }).run({ service_type: "Visita", starts_at: ESCOLHIDO, confirmed: true, name: "Carla Teste" }, semTelefone());
      expect(result).toMatchObject({ ok: true, data: { appointmentId: "bk_web" } });
      expect(seen[0]).toMatchObject({ attendee: { name: "Carla Teste", email: "reservas@ozavo.test" }, bookingFieldsResponses: { notes: expect.stringContaining("Nome: Carla Teste. Telefone: não há") } });
    });

    it("sem e-mail técnico e sem e-mail da pessoa, o 400 do Cal.com vira pendência humana com o motivo mascarado no diagnóstico", async () => {
      const recusa = { status: "error", error: { message: "Attendee must have at least one contact method (email or phone number)", details: { name: "Carla Teste" } } };
      const { net } = calcom([{ status: 400, body: recusa }]);
      vi.mocked(createFollowUp).mockClear();
      const result = await createAgendaMarcar({ agenda: createCalcomAgenda(base, net) }).run({ service_type: "Visita", starts_at: ESCOLHIDO, confirmed: true, name: "Carla Teste" }, semTelefone());
      expect(result).toMatchObject({ ok: false, data: { followUpId: "pending-1" } });
      expect(createFollowUp).toHaveBeenCalledOnce();
      expect(result.message).not.toContain("e-mail");
      expect(result.diagnostic).toContain("HTTP 400");
      expect(result.diagnostic).toContain("at least one contact method");
      expect(result.diagnostic).not.toContain("Carla");
    });
  });

  it("nome, e-mail, empresa e processo são texto sobre quem ligou: a linha do tempo não os guarda", () => {
    const tool = createAgendaMarcar();
    expect(toolCalledArgs(tool, { name: "Ana", email: "ana@paoquente.com.br" })).toEqual({ omitted: "personal_text" });
  });
});

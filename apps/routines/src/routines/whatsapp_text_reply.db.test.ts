import { assumeHandoff, encryptSecret, releaseHandoff, requestHandoff, withOrg, withSystem } from "@ozavo/core";
import { afterAll, describe, expect, it } from "vitest";
import { loadWhatsAppConnector } from "@ozavo/tools";
import { createOrganization, depsFor, enableRealSend, fakeFetch, fakeLookup, notificationsOf, openTestDbs, putSetting, secretKey, t0, task } from "../../test/helpers";
import routine, { FAILURE_REPLY } from "./whatsapp_text_reply";

const { app, owner } = openTestDbs();
const phone = "+5511999998888";

afterAll(async () => { await app.close(); await owner.close(); });

async function account(org: string, enabled: boolean, template: { name: string; language: string } | null = null, ceiling = 100000, realSend = true): Promise<void> {
  if (realSend) await enableRealSend(app, org);
  await withSystem(app, (q) => q.exec(
    `insert into whatsapp_meta_accounts
      (organization_id, business_account_id, phone_number_id, display_label, access_token_enc, verify_token_enc, app_secret_enc, enabled, message_cost_microcents, cost_ceiling_microcents, reply_template_name, reply_template_language, created_at, updated_at)
      values ($1, $2, $3, 'Teste', $4, $5, $6, $7, 100, $11, $8, $9, $10, $10)`,
    [org, `business-test-${org}`, `phone-test-${org}`, encryptSecret("access-test", secretKey), encryptSecret("verify-test", secretKey), encryptSecret("app-secret-test", secretKey), enabled, template?.name ?? null, template?.language ?? null, t0, ceiling],
  ));
}

async function conversation(org: string, at = t0): Promise<void> {
  await withSystem(app, (q) => q.exec("insert into whatsapp_meta_conversations (organization_id, phone_e164, last_inbound_at) values ($1, $2, $3)", [org, phone, at]));
}

describe("whatsapp_text_reply ponta a ponta", () => {
  it("responde pela Meta falsa com wamid real, texto conservador, evento e uso", async () => {
    const now = new Date("2031-03-01T15:00:00Z");
    const org = await createOrganization(app, "WhatsApp Meta E2E"); await account(org, true); await conversation(org, now);
    const net = fakeFetch(() => new Response(JSON.stringify({ messages: [{ id: "wamid.reply" }] }), { status: 200 }));
    await routine.run(task(org, "whatsapp_text_reply", { messageId: "wamid.in", phone, text: "Qual o horário?", receivedAt: new Date(2000, 0, 1).toISOString() }), depsFor(app, { fetch: net.fetch, lookup: fakeLookup(), clock: { now: () => now } }));
    const message = await withSystem(app, (q) => q.one<{ message_id: string; body: string; status: string }>("select message_id, body, status from whatsapp_meta_messages where organization_id = $1 and direction = 'outbound'", [org]));
    expect(message).toMatchObject({ message_id: "wamid.reply", status: "sent" }); expect(message?.body).toContain("Não encontrei");
    expect(net.requests[0]?.body).toMatchObject({ type: "text", text: { body: expect.stringContaining("Não encontrei") } });
    const event = await withSystem(app, (q) => q.one<{ kind: string; payload: Record<string, unknown> }>("select kind, payload from organization_events where organization_id = $1 order by id desc limit 1", [org]));
    expect(event).toMatchObject({ kind: "whatsapp_meta_message_sent", payload: { messageId: "wamid.reply", grounded: false } });
    expect(await withSystem(app, (q) => q.one<{ count: string }>("select count(*)::text as count from usage_ledger where organization_id = $1 and component = 'whatsapp_meta'", [org]))).toEqual({ count: "1" });
  });

  it("não chama a Meta quando a chave está desligada e registra aviso e falha", async () => {
    const now = new Date("2031-03-01T15:00:00Z");
    const org = await createOrganization(app, "WhatsApp Meta desligado"); await account(org, false); await conversation(org, now); const net = fakeFetch();
    await routine.run(task(org, "whatsapp_text_reply", { messageId: "wamid.off", phone, text: "Olá", receivedAt: t0.toISOString() }), depsFor(app, { fetch: net.fetch, lookup: fakeLookup(), clock: { now: () => now } }));
    expect(net.requests).toHaveLength(0); expect(await withSystem(app, (q) => q.one<{ kind: string }>("select kind from organization_events where organization_id = $1 order by id desc limit 1", [org]))).toEqual({ kind: "whatsapp_meta_message_failed" });
    expect((await notificationsOf(app, org)).map((item) => item.body).join(" ")).toContain("Não consegui");
  });

  it("usa template quando o relógio injetado está fora da janela de 24 horas", async () => {
    const now = new Date("2031-03-01T15:00:00Z");
    const org = await createOrganization(app, "WhatsApp Meta template"); await account(org, true, { name: "resposta_fora_da_janela", language: "pt_BR" }); await conversation(org, new Date(now.getTime() - 25 * 60 * 60 * 1000));
    const net = fakeFetch(() => new Response(JSON.stringify({ messages: [{ id: "wamid.template" }] }), { status: 200 }));
    await routine.run(task(org, "whatsapp_text_reply", { messageId: "wamid.template.in", phone, text: "Ainda está aí?", receivedAt: t0.toISOString() }), depsFor(app, { fetch: net.fetch, lookup: fakeLookup(), clock: { now: () => now } }));
    expect(net.requests[0]?.body).toMatchObject({ type: "template", template: { name: "resposta_fora_da_janela", language: { code: "pt_BR" } } });
  });

  const now = new Date("2031-03-01T15:00:00Z");
  const run = (org: string, id: string, net: ReturnType<typeof fakeFetch>, at = now) =>
    routine.run(task(org, "whatsapp_text_reply", { messageId: id, phone, text: "Olá", receivedAt: t0.toISOString() }), depsFor(app, { fetch: net.fetch, lookup: fakeLookup(), clock: { now: () => at } }));
  const lastEvent = (org: string) => withSystem(app, (q) => q.one<{ kind: string; payload: { reason?: string } }>("select kind, payload from organization_events where organization_id = $1 order by id desc limit 1", [org]));
  const ledger = async (org: string) => (await withSystem(app, (q) => q.one<{ count: string }>("select count(*)::text as count from usage_ledger where organization_id = $1 and component = 'whatsapp_meta'", [org])))?.count;

  const handoffsOf = (org: string) => withSystem(app, (q) => q.many<{ id: string; status: string; requested_by: string; summary: string }>("select id, status, requested_by, summary from human_handoffs where organization_id = $1 order by created_at", [org]));
  const ok = () => new Response(JSON.stringify({ messages: [{ id: `wamid.${Math.random()}` }] }), { status: 200 });

  it("RF-04: sem resposta na base, o agente responde uma vez e passa a conversa para uma pessoa; depois disso nada automático sai", async () => {
    const org = await createOrganization(app, "WhatsApp Meta fila humana"); await account(org, true); await conversation(org, now);
    const net = fakeFetch(ok);
    await run(org, "wamid.fila.1", net);
    expect(net.requests).toHaveLength(1);
    const [queued] = await handoffsOf(org);
    expect(queued).toMatchObject({ status: "waiting", requested_by: "agent" }); expect(queued?.summary).toContain("Olá");
    // Nova mensagem de quem escreveu, com a conversa na fila: o agente não responde nem avisa falha.
    await run(org, "wamid.fila.2", net);
    expect(net.requests).toHaveLength(1); expect(await ledger(org)).toBe("1");
    expect(await notificationsOf(app, org)).toEqual([]);
    expect(await lastEvent(org)).toMatchObject({ kind: "human_handoff_suppressed", payload: { what: "text_reply", messageId: "wamid.fila.2" } });
    // Em atendimento continua calado; devolvida, o agente volta a responder.
    await withOrg(app, org, async (q) => {
      const user = (await q.one<{ id: string }>("insert into users (organization_id, email, name, password_hash, role) values ($1, $2, 'Ana', 'x', 'operator') returning id", [org, `ana-${org}@example.test`]))!.id;
      await assumeHandoff(q, queued!.id, user, now);
    });
    await run(org, "wamid.fila.3", net);
    expect(net.requests).toHaveLength(1);
  });

  it("RF-04: conversa posta na fila pela equipe antes da mensagem: nada sai e não vira falha", async () => {
    const org = await createOrganization(app, "WhatsApp Meta fila equipe"); await account(org, true); await conversation(org, now);
    await withOrg(app, org, (q) => requestHandoff(q, { phone, reason: "Pediu uma pessoa", summary: "Quer a coordenação", requestedBy: "staff" }, now));
    const net = fakeFetch(ok);
    await run(org, "wamid.equipe.1", net);
    expect(net.requests).toHaveLength(0); expect(await ledger(org)).toBe("0");
    expect(await notificationsOf(app, org)).toEqual([]);
    expect(await withSystem(app, (q) => q.one<{ n: string }>("select count(*)::text as n from organization_events where organization_id = $1 and kind = 'whatsapp_meta_message_failed'", [org]))).toEqual({ n: "0" });
    const [handoff] = await handoffsOf(org);
    const user = await withOrg(app, org, async (q) => (await q.one<{ id: string }>("insert into users (organization_id, email, name, password_hash, role) values ($1, $2, 'Bia', 'x', 'manager') returning id", [org, `bia-${org}@example.test`]))!.id);
    await withOrg(app, org, (q) => releaseHandoff(q, handoff!.id, { userId: user, note: null, force: true }, now));
    await run(org, "wamid.equipe.2", net);
    expect(net.requests).toHaveLength(1);
  });

  it("recusa quando o teto de custo já foi atingido: nada sai e nada é cobrado", async () => {
    const org = await createOrganization(app, "WhatsApp Meta teto"); await account(org, true, null, 1000); await conversation(org, now);
    await withSystem(app, (q) => q.exec("insert into usage_ledger (organization_id, call_id, engine, cost_cents, cost_microcents, at, component) values ($1, null, 'whatsapp-meta', 0, 950, $2, 'whatsapp_meta')", [org, now]));
    const net = fakeFetch();
    await run(org, "wamid.teto", net);
    expect(net.requests).toHaveLength(0); expect(await ledger(org)).toBe("1");
    expect(await lastEvent(org)).toMatchObject({ kind: "whatsapp_meta_message_failed", payload: { reason: expect.stringContaining("teto") } });
  });

  it("não envia para quem pediu para não receber (opt-out) nem para número na lista de não ligar", async () => {
    const optOut = await createOrganization(app, "WhatsApp Meta optout"); await account(optOut, true); await conversation(optOut, now);
    await withSystem(app, (q) => q.exec("insert into funnel_contacts (organization_id, name, phone_e164, source, contact_basis, opted_out, created_at) values ($1, 'Inventada', $2, 'teste', 'pediu contato', true, $3)", [optOut, phone, now]));
    const net1 = fakeFetch(); await run(optOut, "wamid.optout", net1);
    expect(net1.requests).toHaveLength(0); expect(await lastEvent(optOut)).toMatchObject({ kind: "whatsapp_meta_message_failed", payload: { reason: expect.stringContaining("opted out") } });
    const dnc = await createOrganization(app, "WhatsApp Meta dnc"); await account(dnc, true); await conversation(dnc, now);
    await withSystem(app, (q) => q.exec("insert into do_not_call (organization_id, e164, reason) values ($1, $2, 'teste')", [dnc, phone]));
    const net2 = fakeFetch(); await run(dnc, "wamid.dnc", net2);
    expect(net2.requests).toHaveLength(0); expect(await lastEvent(dnc)).toMatchObject({ kind: "whatsapp_meta_message_failed", payload: { reason: expect.stringContaining("do-not-contact") } });
    expect(await ledger(dnc)).toBe("0");
  });

  it("resposta a mensagem recebida dentro das 24 h sai mesmo fora do horário de contato", async () => {
    const org = await createOrganization(app, "WhatsApp Meta horario"); await account(org, true);
    const night = new Date("2031-03-01T05:00:00Z"); await conversation(org, night);
    const net = fakeFetch(() => new Response(JSON.stringify({ messages: [{ id: "wamid.noite.reply" }] }), { status: 200 }));
    await run(org, "wamid.noite", net, night);
    expect(net.requests).toHaveLength(1); expect(await lastEvent(org)).toMatchObject({ kind: "whatsapp_meta_message_sent" });
  });

  it("fora do horário, quem escreveu ainda é respondido, mas chave real desligada, opt-out e do_not_call seguem barrando", async () => {
    const night = new Date("2031-03-01T05:00:00Z");
    const off = await createOrganization(app, "WhatsApp Meta noite sem chave"); await account(off, true, null, 100000, false); await conversation(off, night);
    const net0 = fakeFetch(); await run(off, "wamid.noite.off", net0, night);
    expect(net0.requests).toHaveLength(0); expect(await lastEvent(off)).toMatchObject({ kind: "whatsapp_meta_message_failed", payload: { reason: expect.stringContaining("Real sending is turned off") } });
    const dnc = await createOrganization(app, "WhatsApp Meta noite dnc"); await account(dnc, true); await conversation(dnc, night);
    await withSystem(app, (q) => q.exec("insert into do_not_call (organization_id, e164, reason) values ($1, $2, 'teste')", [dnc, phone]));
    const net1 = fakeFetch(); await run(dnc, "wamid.noite.dnc", net1, night);
    expect(net1.requests).toHaveLength(0); expect(await lastEvent(dnc)).toMatchObject({ kind: "whatsapp_meta_message_failed", payload: { reason: expect.stringContaining("do-not-contact") } });
  });

  it("fora da janela sem template configurado: recusa, avisa o painel e não chama a Meta", async () => {
    const org = await createOrganization(app, "WhatsApp Meta sem template"); await account(org, true); await conversation(org, new Date(now.getTime() - 25 * 3600_000));
    const net = fakeFetch(); await run(org, "wamid.semtemplate", net);
    expect(net.requests).toHaveLength(0); expect(await lastEvent(org)).toMatchObject({ kind: "whatsapp_meta_message_failed", payload: { reason: expect.stringContaining("24 horas") } });
    expect((await notificationsOf(app, org)).map((item) => item.body).join(" ")).toContain("template");
  });

  it("template inexistente na Meta: falha registrada, sem cobrança, e sem frase de desculpa fora da janela", async () => {
    const org = await createOrganization(app, "WhatsApp Meta template ruim"); await account(org, true, { name: "nao_existe", language: "pt_BR" }); await conversation(org, new Date(now.getTime() - 25 * 3600_000));
    const net = fakeFetch(() => new Response(JSON.stringify({ error: { code: 132001 } }), { status: 404 }));
    await expect(run(org, "wamid.tplruim", net)).rejects.toThrow("HTTP 404");
    expect(net.requests).toHaveLength(1); expect(await ledger(org)).toBe("0");
    expect(await lastEvent(org)).toMatchObject({ kind: "whatsapp_meta_message_failed" });
  });

  it("falha de envio dentro da janela: quem escreveu recebe uma frase curta, a equipe é avisada e nada é cobrado", async () => {
    const org = await createOrganization(app, "WhatsApp Meta falha"); await account(org, true); await conversation(org, now);
    let calls = 0;
    const net = fakeFetch(() => (++calls === 1 ? new Response("erro", { status: 500 }) : new Response(JSON.stringify({ messages: [{ id: "wamid.desculpa" }] }), { status: 200 })));
    await expect(run(org, "wamid.falha", net)).rejects.toThrow("HTTP 500");
    expect(net.requests).toHaveLength(2);
    expect(net.requests[1]?.body).toMatchObject({ type: "text", text: { body: FAILURE_REPLY } });
    expect(await ledger(org)).toBe("0");
    expect((await notificationsOf(app, org)).map((item) => item.body).join(" ")).toContain("Não consegui");
  });

  it("quando a Meta está desligada o conector legado continua valendo; ligada, vale a Meta", async () => {
    const org = await createOrganization(app, "WhatsApp Meta legado"); await account(org, false);
    await putSetting(app, org, "whatsapp.connector", { type: "waha" });
    const off = await withOrg(app, org, (q) => loadWhatsAppConnector(q, secretKey));
    expect(off?.type).toBe("waha");
    await withSystem(app, (q) => q.exec("update whatsapp_meta_accounts set enabled = true where organization_id = $1", [org]));
    const on = await withOrg(app, org, (q) => loadWhatsAppConnector(q, secretKey));
    expect(on?.type).toBe("meta");
  });

  it("a conta nasce com a chave desligada e custo zero quando nada é informado", async () => {
    const org = await createOrganization(app, "WhatsApp Meta padrao");
    await withSystem(app, (q) => q.exec("insert into whatsapp_meta_accounts (organization_id, business_account_id, phone_number_id, access_token_enc, verify_token_enc, app_secret_enc, created_at, updated_at) values ($1, 'b', $2, 'x', 'y', 'z', $3, $3)", [org, `phone-default-${org}`, t0]));
    expect(await withSystem(app, (q) => q.one("select enabled, message_cost_microcents::text as cost, cost_ceiling_microcents::text as ceiling from whatsapp_meta_accounts where organization_id = $1", [org]))).toEqual({ enabled: false, cost: "0", ceiling: "0" });
  });
});

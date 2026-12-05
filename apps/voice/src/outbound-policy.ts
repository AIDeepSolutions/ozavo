import { humanHandoffOpen, isWithinLocalWindow, readTenantProfile, realSendEnabled, toE164, type Clock, type OrgQuery } from "@ozavo/core";

export type OutboundRefusalCode = "tenant_suspended" | "outbound_disabled" | "real_send_disabled" | "outside_window" | "do_not_call" | "human_attending" | "daily_cap_reached" | "attempts_exhausted";
export type OutboundDecision = { allowed: true } | { allowed: false; code: OutboundRefusalCode; message: string };

interface PolicyRow {
  enabled: boolean;
  daily_cap_per_line: number;
  window_start: string;
  window_end: string;
  max_attempts_per_contact: number;
  timezone: string;
}

const refuse = (code: OutboundRefusalCode, message: string): OutboundDecision => ({ allowed: false, code, message });

/**
 * Toda ligação feita pelo agente passa por aqui antes de existir. As contagens leem `calls`:
 * recusa não conta como ligação feita.
 *
 * Chame dentro da MESMA transação (`withOrg`) que cria a linha em `calls`: a leitura da política
 * tranca a linha dela (`for update`) até a transação confirmar, então duas ligações da mesma
 * organização conferem e gravam uma de cada vez, e o teto não é furado por corrida.
 *
 * `lineE164` é o número da linha por onde a ligação vai sair (o `from_e164` da chamada). Sem ele,
 * o teto diário conta todas as ligações de saída da organização.
 */
export async function checkOutboundAllowed(q: OrgQuery, toE164Input: string, clock: Clock, lineE164?: string | null): Promise<OutboundDecision> {
  if ((await readTenantProfile(q)).status !== "active") return refuse("tenant_suspended", "This company is suspended. Ask the platform to review billing.");
  if (!(await realSendEnabled(q))) return refuse("real_send_disabled", "Real outbound calls are turned off for this organization.");
  const policy = await q.one<PolicyRow>(
    "select enabled, daily_cap_per_line, window_start::text, window_end::text, max_attempts_per_contact, timezone from outbound_policy where organization_id = $1 for update",
    [q.organizationId],
  );
  if (!policy?.enabled) return refuse("outbound_disabled", "Outbound calls are turned off for this organization.");

  const to = toE164(toE164Input) ?? toE164Input;
  const blocked = await q.one(
    `select 1 as hit from do_not_call where organization_id = $1 and e164 = $2
       union all select 1 from funnel_contacts where organization_id = $1 and phone_e164 = $2 and opted_out`,
    [q.organizationId, to],
  );
  if (blocked) return refuse("do_not_call", `${to} is on the do-not-call list.`);

  // Conversa aberta na fila humana suspende toda automação para o telefone (RF-04), a voz inclusive.
  // Só o agente origina ligação por aqui (painel, hook e API de integração); não existe caminho de
  // ligação feita pela pessoa que atende, então não há exceção a abrir.
  if (await humanHandoffOpen(q, to)) return refuse("human_attending", `${to} is being attended by a person; automatic calls are suspended.`);

  const now = clock.now();
  // Janela que atravessa a meia-noite (22:00 às 06:00) vale nas duas pontas; a conta é a do portão de mensagens.
  if (!isWithinLocalWindow(now, policy.window_start, policy.window_end, policy.timezone)) {
    return refuse("outside_window", `Outbound calls are allowed from ${policy.window_start.slice(0, 5)} to ${policy.window_end.slice(0, 5)} (${policy.timezone}).`);
  }

  // O dia começa à meia-noite do fuso da política; a conta é do banco, que conhece horário de verão.
  const today = await q.one<{ count: number }>(
    `select count(*)::int as count from calls
      where organization_id = $1 and direction = 'outbound' and status <> 'refused'
        and started_at >= date_trunc('day', $2::timestamptz at time zone $3) at time zone $3
        and ($4::text is null or from_e164 = $4)`,
    [q.organizationId, now, policy.timezone, lineE164 ?? null],
  );
  if ((today?.count ?? 0) >= policy.daily_cap_per_line) {
    return refuse("daily_cap_reached", `This line already made ${today?.count} outbound calls today; the daily cap is ${policy.daily_cap_per_line}.`);
  }

  const attempts = await q.one<{ count: number }>(
    "select count(*)::int as count from calls where organization_id = $1 and direction = 'outbound' and status <> 'refused' and to_e164 = $2",
    [q.organizationId, to],
  );
  if ((attempts?.count ?? 0) >= policy.max_attempts_per_contact) {
    return refuse("attempts_exhausted", `${to} was already called ${attempts?.count} times; the limit per contact is ${policy.max_attempts_per_contact}.`);
  }
  return { allowed: true };
}

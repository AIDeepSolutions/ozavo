import { encryptSecret, recordOrgEvent } from "@ozavo/core";
import { ApiError, handle, notFound } from "../../../../../server/context";
import { TRUNK_COLUMNS, trunkPatch } from "../../../../../server/shapes";
import { applyTrunks, requireIpModeForAddresses, requireNumericInbound } from "../store";

export const PATCH = handle(
  {
    body: trunkPatch,
    configure: true,
    after: async (trunk: object | null, { deps, session }) => ({ ...trunk, ...(await applyTrunks(deps, session.organizationId)) }),
  },
  async ({ q, params, body, deps, session }) => {
    const current = await q.one<{
      name: string;
      host: string;
      username: string | null;
      secretEnc: string | null;
      authMode: string;
      callerId: string | null;
      callerDisplayName: string | null;
      sipTls: boolean;
      enabled: boolean;
      matchExtra: string[];
      outboundHost: string | null;
      telephonyBrlPerMinute: number | null;
      telephonyRounding: string;
      monthlyFeeBrl: number | null;
    }>(
      `select name, host, username, secret_enc as "secretEnc", auth_mode as "authMode", caller_id_e164 as "callerId", caller_display_name as "callerDisplayName", sip_tls as "sipTls", enabled,
              match_extra as "matchExtra", outbound_host as "outboundHost",
              telephony_brl_per_minute::float8 as "telephonyBrlPerMinute", telephony_rounding as "telephonyRounding", monthly_fee_brl::float8 as "monthlyFeeBrl" from trunks where id = $1`,
      [params.id],
    );
    if (!current) throw notFound();
    const { password, ...rest } = body;
    const merged = { ...current, ...rest };
    requireIpModeForAddresses(merged.authMode, merged.matchExtra?.length ?? 0, merged.outboundHost ?? null);
    requireNumericInbound(merged.authMode, merged.host, merged.matchExtra ?? []);
    // A senha gravada só vale para o destino para o qual foi digitada. Sem isso, quem pode editar a
    // linha apontava o host para um servidor seu e recebia, no registro, a senha do provedor.
    const sameDestination = merged.host === current.host && merged.username === current.username && merged.authMode === current.authMode;
    let secretEnc = password ? encryptSecret(password, deps.secretKey) : current.secretEnc;
    if (!password && !sameDestination && current.secretEnc !== null) {
      // Autenticação por IP não usa senha: em vez de pedir uma, a antiga é apagada.
      if (merged.authMode !== "ip") throw new ApiError(400, "password_required", "When the provider address or the user changes, enter the password again.");
      secretEnc = null;
    }
    const next = { ...merged, secretEnc };
    // Linha alterada volta a "não verificada": o teste anterior valia para a configuração antiga.
    const updated = await q.one<{ id: string; name: string; enabled: boolean }>(
      `update trunks set name = $2, host = $3, username = $4, secret_enc = $5, auth_mode = $6, caller_id_e164 = $7, match_extra = $8, outbound_host = $9, caller_display_name = $10, sip_tls = $11,
              telephony_brl_per_minute = $12, telephony_rounding = $13, monthly_fee_brl = $14, enabled = $15, status = case when $15 then 'unverified' else 'off' end
        where id = $1 returning ${TRUNK_COLUMNS}`,
      [params.id, next.name, next.host, next.username, next.secretEnc, next.authMode, next.callerId, next.matchExtra ?? [], next.outboundHost ?? null, next.callerDisplayName ?? null, next.sipTls, next.telephonyBrlPerMinute ?? null, next.telephonyRounding, next.monthlyFeeBrl ?? null, next.enabled],
    );
    // Ligar ou desligar a linha é registrado com quem fez; salvar outros campos não escreve evento.
    if (updated && next.enabled !== current.enabled) {
      await recordOrgEvent(q, "trunk_activation_changed", { trunkId: params.id, name: updated.name, enabled: next.enabled, previous: current.enabled }, deps.clock.now(), session.userId);
    }
    return updated;
  },
);

// Os números caem junto com a linha no banco (cascade), e número que some sem ninguém pedir é
// chamada que para de ser atendida. Por isso a linha só sai depois que os números dela saíram.
export const DELETE = handle(
  {
    configure: true,
    after: (_deleted, { deps, session }) => applyTrunks(deps, session.organizationId),
  },
  async ({ q, params }) => {
    const numbers = await q.one<{ total: number }>("select count(*)::int as total from phone_numbers where trunk_id = $1", [params.id]);
    const total = numbers?.total ?? 0;
    if (total > 0) throw new ApiError(409, "trunk_has_numbers", `This line still has ${total} number(s). Remove or move them before removing the line.`);
    if ((await q.exec("delete from trunks where id = $1", [params.id])) === 0) throw notFound();
    return null;
  },
);

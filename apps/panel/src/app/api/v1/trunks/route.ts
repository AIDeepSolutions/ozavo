import { encryptSecret, recordOrgEvent } from "@ozavo/core";
import { handle } from "../../../../server/context";
import { TRUNK_COLUMNS, trunkCreate } from "../../../../server/shapes";
import { applyTrunks, requireIpModeForAddresses, requireNumericInbound } from "./store";

export const GET = handle({}, ({ q }) => q.many(`select ${TRUNK_COLUMNS} from trunks order by name`));

export const POST = handle(
  {
    body: trunkCreate,
    configure: true,
    after: async (trunk: object | null, { deps, session }) => ({ ...trunk, ...(await applyTrunks(deps, session.organizationId)) }),
  },
  async ({ q, body, deps, session }) => {
    requireIpModeForAddresses(body.authMode, body.matchExtra?.length ?? 0, body.outboundHost ?? null);
    requireNumericInbound(body.authMode, body.host, body.matchExtra ?? []);
    const created = await q.one<{ id: string; name: string; enabled: boolean }>(
      `insert into trunks (organization_id, name, host, username, secret_enc, auth_mode, caller_id_e164, match_extra, outbound_host, caller_display_name, sip_tls, telephony_brl_per_minute, telephony_rounding, monthly_fee_brl, enabled)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) returning ${TRUNK_COLUMNS}`,
      [
        q.organizationId,
        body.name,
        body.host,
        body.username ?? null,
        body.password ? encryptSecret(body.password, deps.secretKey) : null,
        body.authMode,
        body.callerId ?? null,
        body.matchExtra ?? [],
        body.outboundHost ?? null,
        body.callerDisplayName ?? null,
        body.sipTls ?? false,
        body.telephonyBrlPerMinute === undefined ? 0 : body.telephonyBrlPerMinute,
        body.telephonyRounding ?? "minute",
        body.monthlyFeeBrl ?? null,
        // Linha nova nasce desligada: ligar é um ato próprio, com ator na linha do tempo.
        body.enabled ?? false,
      ],
    );
    if (created?.enabled) await recordOrgEvent(q, "trunk_activation_changed", { trunkId: created.id, name: created.name, enabled: true, previous: null }, deps.clock.now(), session.userId);
    return created;
  },
);

// A chave de acionamento da linha (t921), do lado da voz. Desligada = a linha não entra no arquivo
// do Asterisk (zero REGISTER, zero qualify, nenhum destino) e nenhuma chamada de saída nasce por
// ela; a linha que já estava ligada (a Telera) continua byte a byte igual.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { withSystem } from "@ozavo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openTestDbs } from "../../../packages/core/test/helpers";
import { AsteriskCalls } from "./asterisk-transport";
import { startOutboundCall } from "./outbound";
import { createAgent, createOrganization, createPhoneNumber, createTrunk, fakeAri, fakeClock, secretKey, enableRealSend } from "./testing/db";
import { applyTrunks, checkTrunks, type TrunksDeps } from "./trunks";

const { app, owner } = openTestDbs();
let scratch: string;
beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "ozavo-chave-"));
});
afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
  await app.close();
  await owner.close();
});

const setEnabled = (id: string, enabled: boolean) => withSystem(app, (q) => q.exec("update trunks set enabled = $2 where id = $1", [id, enabled]));
const statusOf = (id: string) => withSystem(app, (q) => q.one<{ status: string; last_error: string | null }>("select status, last_error from trunks where id = $1", [id]));
const deps = (file: string, ari = fakeAri()): TrunksDeps => ({ db: app, ari, clock: fakeClock(), secretKey, file, publicIp: "203.0.113.10", log: () => undefined });

describe("chave de acionamento da linha", { timeout: 120_000 }, () => {
  it("linha desligada não gera seção, registro nem qualify, e a linha ligada continua idêntica; ligar traz tudo", async () => {
    const organizationId = await createOrganization(app, "chave-conf");
    const telera = await createTrunk(app, organizationId, { host: "sip.telera.example", username: "telera1", password: "senha-telera", sipTls: false });
    const file = path.join(scratch, "conf", "pjsip_trunks.conf");
    const ari = fakeAri();
    ari.loadsFile = file;

    expect((await applyTrunks(deps(file, ari))).applied).toBe(true);
    const antes = await readFile(file, "utf8");
    expect(antes).toContain(`[trunk-${telera}-registration]`);

    const nova = await createTrunk(app, organizationId, { host: "sip.voicecorp.example", username: "voice1", password: "senha-nova", sipTls: false });
    await setEnabled(nova, false);
    expect((await applyTrunks(deps(file, ari))).applied).toBe(true);
    const depois = await readFile(file, "utf8");
    expect(depois).toBe(antes);
    expect(depois).not.toContain(nova);
    expect(depois).not.toContain("voicecorp");
    expect(depois.match(/type=registration/g)).toHaveLength(1);
    expect(await statusOf(nova)).toEqual({ status: "off", last_error: null });

    await setEnabled(nova, true);
    expect((await applyTrunks(deps(file, ari))).applied).toBe(true);
    const ligada = await readFile(file, "utf8");
    expect(ligada).toContain(`[trunk-${nova}-registration]`);
    expect(ligada).toContain(`[trunk-${telera}-registration]`);
  });

  it("a saúde não conta a linha desligada: nem falha, nem aviso", async () => {
    const organizationId = await createOrganization(app, "chave-saude");
    const nova = await createTrunk(app, organizationId, { host: "sip.parada.example", username: "p1", password: "x" });
    await setEnabled(nova, false);
    const ari = fakeAri();
    const health = await checkTrunks(deps(path.join(scratch, "saude.conf"), ari));
    expect(health.filter((line) => line.id === nova)).toEqual([]);
  });

  it("saída pela linha desligada não origina nada (line_off) e a ligada origina; a política segue valendo", async () => {
    const organizationId = await createOrganization(app, "chave-saida");
    const agentId = await createAgent(app, organizationId);
    const telera = await createTrunk(app, organizationId, { callerId: "+553133334444" });
    const nova = await createTrunk(app, organizationId, { callerId: "+553133335555" });
    await createPhoneNumber(app, organizationId, nova, "+553133335555", agentId);
    await setEnabled(nova, false);
    await withSystem(app, (q) => q.exec("insert into outbound_policy (organization_id, enabled, window_start, window_end) values ($1, true, '00:00', '23:59')", [organizationId]));
    await enableRealSend(app, organizationId);
    const ari = fakeAri();
    const clock = fakeClock();
    const calls = new AsteriskCalls({ ari, db: app, clock, log: () => undefined });
    const dial = () => startOutboundCall({ db: app, ari, clock, calls, log: () => undefined }, { organizationId, agentId, toE164: "+5531999998888" });

    expect(await dial()).toMatchObject({ code: "line_off" });
    expect(ari.originated).toEqual([]);
    expect(telera).not.toBe(nova);

    await setEnabled(nova, true);
    expect(await dial()).toMatchObject({ callId: expect.any(String) });
    expect(ari.originated.map((call) => call.endpoint)).toEqual([`PJSIP/5531999998888@trunk-${nova}`]);

    // Política desligada: ligar a linha não abre a saída.
    await withSystem(app, (q) => q.exec("update outbound_policy set enabled = false where organization_id = $1", [organizationId]));
    ari.originated.length = 0;
    expect(await dial()).toMatchObject({ code: "outbound_disabled" });
    expect(ari.originated).toEqual([]);
  });

  it("agente sem número, e a única linha da empresa desligada: line_off, e não 'dê um número ao agente'", async () => {
    const organizationId = await createOrganization(app, "chave-saida-sem-numero");
    const agentId = await createAgent(app, organizationId);
    const unica = await createTrunk(app, organizationId, { callerId: "+553133336666" });
    await setEnabled(unica, false);
    await withSystem(app, (q) => q.exec("insert into outbound_policy (organization_id, enabled, window_start, window_end) values ($1, true, '00:00', '23:59')", [organizationId]));
    await enableRealSend(app, organizationId);
    const ari = fakeAri();
    const clock = fakeClock();
    const calls = new AsteriskCalls({ ari, db: app, clock, log: () => undefined });
    const dial = () => startOutboundCall({ db: app, ari, clock, calls, log: () => undefined }, { organizationId, agentId, toE164: "+5531999997777" });

    expect(await dial()).toMatchObject({ code: "line_off" });
    expect(ari.originated).toEqual([]);
    // Empresa sem linha nenhuma segue com a recusa de sempre: a linha desligada de outra empresa não muda isso.
    const outra = await createOrganization(app, "chave-saida-sem-linha");
    const outroAgente = await createAgent(app, outra);
    expect(await startOutboundCall({ db: app, ari, clock, calls, log: () => undefined }, { organizationId: outra, agentId: outroAgente, toE164: "+5531999997777" })).toMatchObject({ code: "no_line" });

    await setEnabled(unica, true);
    expect(await dial()).toMatchObject({ callId: expect.any(String) });
    expect(ari.originated.map((call) => call.endpoint)).toEqual([`PJSIP/5531999997777@trunk-${unica}`]);
  });
});

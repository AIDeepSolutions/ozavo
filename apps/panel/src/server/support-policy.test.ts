import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalPath, classifyRoute, supportRefusal } from "./support-policy";

const API = path.resolve(import.meta.dirname, "../app/api/v1");
const routes = (readdirSync(API, { recursive: true }) as string[])
  .map((file) => file.split(path.sep).join("/"))
  .filter((file) => file.endsWith("/route.ts"))
  .map((file) => `/api/v1/${file.slice(0, -"/route.ts".length)}`)
  .sort();

describe("política do modo suporte", () => {
  it("toda rota do painel tem uma classe: rota nova sem decisão reprova aqui", () => {
    expect(routes.length).toBeGreaterThan(100);
    expect(routes.filter((route) => classifyRoute(route) === null)).toEqual([]);
  });

  it("caminho sem classe é recusado", () => {
    expect(classifyRoute("/api/v1/rota-nova")).toBeNull();
    expect(supportRefusal("/api/v1/rota-nova", "GET")).toBe("protected_config");
  });

  it.each([
    ["/api/v1/calls", "GET", "personal_data"],
    ["/api/v1/calls/abc/recording", "GET", "personal_data"],
    ["/api/v1/calls/outbound", "POST", "real_send"],
    ["/api/v1/leads", "GET", "personal_data"],
    ["/api/v1/campaigns/run", "POST", "real_send"],
    ["/api/v1/trunks", "GET", null],
    ["/api/v1/trunks/abc", "PATCH", "real_send"],
    ["/api/v1/real-send", "GET", null],
    ["/api/v1/real-send", "PUT", "real_send"],
    ["/api/v1/whatsapp/test", "POST", "real_send"],
    ["/api/v1/whatsapp/connect", "POST", "real_send"],
    ["/api/v1/agents/assist", "POST", "protected_config"],
    ["/api/v1/agents/abc", "PATCH", null],
    ["/api/v1/settings/engine.x.api_key", "PUT", "protected_config"],
    ["/api/v1/settings/engine.x.api_key", "GET", null],
    ["/api/v1/api-keys", "GET", "protected_config"],
    ["/api/v1/finops/plan", "PUT", "protected_config"],
    ["/api/v1/finops/plan", "GET", null],
    ["/api/v1/system/update", "POST", "protected_config"],
    ["/api/v1/team/invites", "POST", null],
    ["/api/v1/support/exit", "POST", null],
    ["/api/v1/platform/tenants", "GET", "protected_config"],
    ["/api/v1/handoffs", "GET", "personal_data"],
    ["/api/v1/handoffs/abc/assume", "POST", "personal_data"],
    ["/api/v1/handoffs/abc/release", "POST", "personal_data"],
    ["/api/v1/collection/real", "GET", "protected_config"],
    ["/api/v1/collection/real", "PUT", "protected_config"],
    ["/api/v1/collection/debts/abc/charge", "POST", "personal_data"],
    ["/api/v1/webhooks/asaas-recupera/org1", "POST", null],
  ])("%s %s → %s", (route, method, expected) => {
    expect(supportRefusal(route, method)).toBe(expected);
  });
});

describe("caminho canônico (t969)", () => {
  it("decodifica uma vez, e a classe é a do caminho decodificado", () => {
    expect(canonicalPath("/api/v1/surveys/%69nvites")).toBe("/api/v1/surveys/invites");
    expect(supportRefusal("/api/v1/surveys/%69nvites", "GET")).toBe(supportRefusal("/api/v1/surveys/invites", "GET"));
  });

  it.each(["/api/v1/a%2fb", "/api/v1/a%2Fb", "/api/v1/a%5cb", "/api/v1/a%ZZ", "/api/v1/%2569nvites", "/api/v1/./x", "/api/v1/../x", "/api//x"])("%s é ambíguo: sem canônico e recusado", (raw) => {
    expect(canonicalPath(raw)).toBeNull();
    expect(supportRefusal(raw, "GET")).toBe("protected_config");
  });
});

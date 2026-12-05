/**
 * O que a sessão de suporte da plataforma faz dentro de uma empresa (t954).
 *
 * Padrão de privacidade: o suporte configura a empresa, mas não vê transcrições, gravações nem dado
 * pessoal de contato, e não envia nem liga de verdade. Ver esses dados só com motivo registrado e
 * aceito pelo dono da empresa: esse caminho NÃO existe aqui, só o bloqueio.
 *
 * É uma lista de PERMISSÃO: cada rota do painel tem uma classe abaixo, pelo prefixo mais longo do
 * caminho. Caminho sem classe é recusado (`protected_config`), então rota nova nasce bloqueada para
 * o suporte; o teste `support-policy.test.ts` percorre todas as rotas e reprova a que ficou sem classe.
 */
export type RouteClass =
  | "allow" // leitura e escrita de configuração
  | "read_only" // só leitura; escrever é recusado (configuração protegida: segredos, plano, chaves)
  | "real_send_writes" // leitura liberada; escrever liga, conecta ou libera envio de verdade
  | "personal" // mostra transcrição, gravação ou dado pessoal de contato: nada passa
  | "personal_send" // como `personal`, e escrever ainda liga ou envia de verdade
  | "deny"; // nada passa (chave, atualização do sistema, cobrança)

const ROUTES: ReadonlyArray<readonly [string, RouteClass]> = [
  // Equipe, agentes e configuração do dia a dia.
  ["/api/v1/team", "allow"],
  ["/api/v1/agents", "allow"],
  ["/api/v1/agents/assist", "deny"], // gasta o motor de IA da empresa
  ["/api/v1/knowledge", "allow"],
  ["/api/v1/engines", "allow"],
  ["/api/v1/tools", "allow"],
  ["/api/v1/phone-numbers", "allow"],
  ["/api/v1/tenant-profile", "allow"],
  ["/api/v1/audit", "allow"],
  ["/api/v1/system/costs", "allow"],
  ["/api/v1/system/health", "allow"],
  ["/api/v1/auth/logout", "allow"],
  ["/api/v1/support/exit", "allow"],
  ["/api/v1/auth/me", "read_only"],
  ["/api/v1/auth/password", "deny"],
  // Configuração protegida: ler sim, escrever não (segredos, plano e cobrança da empresa).
  ["/api/v1/settings", "read_only"],
  ["/api/v1/finops", "read_only"],
  ["/api/v1/asaas", "deny"],
  ["/api/v1/api-keys", "deny"], // uma chave nova seria acesso que sobrevive à sessão e à auditoria
  ["/api/v1/system/update", "deny"],
  ["/api/v1/system/agent", "deny"],
  ["/api/v1/connectors", "deny"],
  ["/api/v1/platform", "deny"],
  // Liga, conecta ou libera o envio real: ler sim, escrever não.
  ["/api/v1/real-send", "real_send_writes"],
  ["/api/v1/trunks", "real_send_writes"],
  ["/api/v1/outbound-policy", "real_send_writes"],
  ["/api/v1/whatsapp", "real_send_writes"],
  ["/api/v1/whatsapp-calls", "real_send_writes"],
  ["/api/v1/surveys", "real_send_writes"], // lançar uma pesquisa envia
  // Dado pessoal de contato, transcrição e gravação.
  ["/api/v1/calls", "personal_send"],
  ["/api/v1/campaigns", "personal_send"],
  ["/api/v1/leads", "personal"],
  ["/api/v1/funnel", "personal"],
  ["/api/v1/follow-ups", "personal"],
  ["/api/v1/visits", "personal"],
  ["/api/v1/collection", "personal"],
  ["/api/v1/collection/real", "deny"], // liga a cobrança de verdade (chave real por escola): o suporte nunca liga
  ["/api/v1/handoffs", "personal"], // fila humana: mostra conversa e dado de contato; assumir ou devolver é do atendente da escola
  ["/api/v1/do-not-call", "personal"],
  ["/api/v1/privacy", "personal"],
  ["/api/v1/approvals", "personal"],
  ["/api/v1/surveys/invites", "personal"],
  ["/api/v1/surveys/tasks", "personal"],
  ["/api/v1/surveys/feedback", "personal"],
  ["/api/v1/integrations", "personal"],
  ["/api/v1/webhook-subscriptions", "personal"],
  ["/api/v1/events", "personal"],
  ["/api/v1/notifications", "personal"],
  // Sem sessão de pessoa (a sessão de suporte nunca chega aqui); liberadas para não confundir.
  ["/api/v1/auth/login", "allow"],
  ["/api/v1/invites", "allow"],
  ["/api/v1/forms", "allow"],
  ["/api/v1/hooks", "allow"],
  ["/api/v1/webhooks", "allow"], // inclui asaas-recupera: público, assinado pelo provedor (SESSIONLESS), sem sessão de suporte
  ["/api/v1/tenants/provision", "allow"],
];

const matches = (path: string, prefix: string): boolean => path === prefix || path.startsWith(`${prefix}/`);

/** A classe da rota pelo prefixo mais longo, ou `null` se nenhuma cobre o caminho. */
export function classifyRoute(path: string): RouteClass | null {
  let best: { length: number; routeClass: RouteClass } | null = null;
  for (const [prefix, routeClass] of ROUTES) if (matches(path, prefix) && (best === null || prefix.length > best.length)) best = { length: prefix.length, routeClass };
  return best?.routeClass ?? null;
}

/**
 * O caminho como o roteador o entende: decodificado uma vez (`/surveys/%69nvites` é `/surveys/invites`).
 * `null` quando é ambíguo e não se deve adivinhar: escape inválido, barra ou contrabarra escapada,
 * segmento `.` ou `..`, barra dupla, ou escape que sobra depois de decodificar (escape duplo).
 */
export function canonicalPath(raw: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (/%2f/i.test(raw) || /%5c/i.test(raw) || path.includes("\\") || path.includes("%") || path.includes("//")) return null;
  if (path.split("/").some((segment) => segment === "." || segment === "..")) return null;
  return path;
}

export type SupportRefusal = "personal_data" | "real_send" | "protected_config";

/** Por que a sessão de suporte não pode chamar esta rota, ou `null` se pode. */
export function supportRefusal(rawPath: string, method: string): SupportRefusal | null {
  const reads = method === "GET" || method === "HEAD";
  const path = canonicalPath(rawPath);
  if (path === null) return "protected_config";
  switch (classifyRoute(path)) {
    case "allow":
      return null;
    case "read_only":
      return reads ? null : "protected_config";
    case "real_send_writes":
      return reads ? null : "real_send";
    case "personal":
      return "personal_data";
    case "personal_send":
      return reads ? "personal_data" : "real_send";
    case "deny":
    case null:
      return "protected_config";
  }
}

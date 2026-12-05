import { captureLead, confirmLeadCapture, findLeadForm, recordOrgEvent, withOrg, type LeadResult, type leadApiSchema, type leadFormSchema } from "@ozavo/core";
import type { z } from "zod";
import type { ApiKeyArgs } from "./api-auth";
import { UNKNOWN_IP, addressBucket, clientIp } from "./client-ip";
import { ApiError, notFound, type ServerDeps } from "./context";
import { leadFailure } from "./leads";
import { createRateLimiter } from "./rate-limit";

// Anti-abuso do formulário público: por endereço e, sem endereço confiável, pelo formulário inteiro.
const FORM_PER_IP = 10;
const FORM_PER_FORM = 300;
const FORM_WINDOW_MS = 10 * 60_000;
const formLimiter = createRateLimiter(FORM_PER_IP, FORM_WINDOW_MS);

/** Só para teste: zera a contagem do limite entre casos. */
export const resetLeadFormLimiter = (): void => formLimiter.clear();

/** O que a página pública mostra. Formulário inexistente ou desligado: 404, sem dizer qual. */
export async function publicLeadForm(deps: ServerDeps, slug: string) {
  const form = await findLeadForm(deps.db, slug);
  if (!form) throw notFound();
  return { schoolName: form.schoolName, units: form.units, grades: form.grades, interests: form.interests, noticeVersion: form.noticeVersion, noticeText: form.noticeText };
}

/**
 * Envio do formulário público (sem login). Limite por IP (429), armadilha para robô (resposta igual
 * à de sucesso, nada gravado), autorização obrigatória na versão vigente do aviso (400). A resposta
 * nunca diz se o telefone já era contato.
 */
export async function submitLeadForm(request: Request, deps: ServerDeps, slug: string, body: z.output<typeof leadFormSchema>): Promise<{ received: true }> {
  const now = deps.clock.now();
  const ip = clientIp(request.headers.get("x-forwarded-for"), deps.trustedProxyHops);
  const key = ip === UNKNOWN_IP ? `lead-form:${slug}` : `lead-form:${slug}:${addressBucket(ip)}`;
  if (!formLimiter.take(key, now, ip === UNKNOWN_IP ? { max: FORM_PER_FORM } : {})) throw new ApiError(429, "too_many_attempts", "Too many submissions. Wait a few minutes and try again.");
  const form = await findLeadForm(deps.db, slug);
  if (!form) throw notFound();
  if (body.website) return { received: true };
  if (body.noticeVersion !== form.noticeVersion) throw new ApiError(400, "notice_outdated", "The privacy notice changed. Reload the form and authorize again.");
  const { name, phone, email, interest, unit, grade } = body;
  try {
    await withOrg(deps.db, form.organizationId, (q) => captureLead(q, {
      channel: "form",
      payload: { name, phone, ...(email ? { email } : {}), ...(interest ? { interest } : {}), ...(unit ? { unit } : {}), ...(grade ? { grade } : {}) },
      source: body.utm?.source ?? "form",
      ...(body.campaign ?? body.utm?.campaign ? { campaign: body.campaign ?? body.utm?.campaign } : {}),
      utm: body.utm ?? {},
      contactBasis: `consent:${form.noticeVersion}`,
      consentVersion: form.noticeVersion,
      confirmationLink: (token) => `${deps.publicUrl.replace(/\/+$/, "")}/forms/confirm/${token}`,
    }, now));
  } catch (error) {
    // Desligado entre a leitura e a gravação: para quem está de fora, o formulário não existe mais.
    if (error instanceof Error && error.message === "module_disabled") throw notFound();
    throw error;
  }
  return { received: true };
}

/** `POST /api/v1/hooks/lead`: chave com `hooks:inbound`, corpo estrito, `Idempotency-Key` opcional. */
export async function receiveLeadHook({ key, body, request, deps, org }: ApiKeyArgs<z.output<typeof leadApiSchema>>): Promise<{ status: number; data: LeadResult }> {
  const requestKey = body.requestKey ?? (request.headers.get("idempotency-key")?.trim().slice(0, 200) || undefined);
  const now = deps.clock.now();
  const { name, phone, email, interest, unit, grade } = body;
  try {
    const result = await org(async (q) => {
      const captured = await captureLead(q, {
        channel: "api",
        ...(requestKey ? { requestKey } : {}),
        payload: { name, phone, ...(email ? { email } : {}), ...(interest ? { interest } : {}), ...(unit ? { unit } : {}), ...(grade ? { grade } : {}) },
        source: body.source,
        ...(body.campaign ?? body.utm?.campaign ? { campaign: body.campaign ?? body.utm?.campaign } : {}),
        utm: body.utm ?? {},
        contactBasis: body.contactBasis,
        ...(body.noticeVersion ? { consentVersion: body.noticeVersion } : {}),
        ...(body.confirmContact ? { confirmedBy: "integrator" as const } : { confirmationLink: (token: string) => `${deps.publicUrl.replace(/\/+$/, "")}/forms/confirm/${token}` }),
      }, now);
      await recordOrgEvent(q, "inbound_hook_received", { slug: "lead", apiKeyId: key.id, captureId: captured.captureId, repeated: captured.repeated }, now);
      return captured;
    });
    return { status: result.repeated ? 200 : 202, data: result };
  } catch (error) {
    return leadFailure(error);
  }
}

/** `POST /api/v1/forms/confirm/[token]`: o contato confirmou pelo link que recebeu. Sem sessão. */
export async function confirmLead(deps: ServerDeps, token: string): Promise<{ confirmed: true }> {
  try {
    return await confirmLeadCapture(deps.db, token, deps.clock.now());
  } catch (error) {
    if (error instanceof Error && error.message === "not_found") throw notFound();
    throw error;
  }
}

import { leadFormSchema } from "@ozavo/core";
import { handlePublic } from "../../../../../server/context";
import { publicLeadForm, submitLeadForm } from "../../../../../server/lead-intake";

// Pública: o formulário da escola (RF-02) é aberto por quem não tem conta. Só existe com o módulo ligado.
export const GET = handlePublic({}, ({ deps, params }) => publicLeadForm(deps, params.slug ?? ""));
export const POST = handlePublic({ body: leadFormSchema }, ({ request, deps, params, body }) => submitLeadForm(request, deps, params.slug ?? "", body));

import { handlePublic } from "../../../../../../server/context";
import { confirmLead } from "../../../../../../server/lead-intake";

// Pública: o contato confirma o próprio telefone (double opt-in) pelo link da mensagem. Só POST: abrir o link não confirma.
export const POST = handlePublic({}, ({ deps, params }) => confirmLead(deps, params.token ?? ""));

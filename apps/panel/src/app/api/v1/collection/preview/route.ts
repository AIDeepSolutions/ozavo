import { previewCollectionPlan } from "@ozavo/core";
import { collectionHandle } from "../../../../../server/collection";

// Só prévia: devolve o que a régua faria e abre as tarefas humanas das suspensões. Nada é executado.
export const POST = collectionHandle({}, async ({ q, deps }) => ({ steps: await previewCollectionPlan(q, deps.clock.now()) }));

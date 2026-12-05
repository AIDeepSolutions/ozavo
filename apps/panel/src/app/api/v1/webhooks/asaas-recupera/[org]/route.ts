import { handleCollectionAsaasWebhook } from "@ozavo/core";
import { serverDeps } from "../../../../../../server/context";

/** Webhook de pagamento do Recupera (sandbox). A escola vem da rota e só vale com o token dela. Erro não ecoa corpo nem token. */
export async function POST(request: Request, context: { params: Promise<Record<string, string> | undefined> }): Promise<Response> {
  try {
    const deps = serverDeps();
    const org = (await context.params)?.org ?? "";
    const token = request.headers.get("asaas-access-token") ?? "";
    // O corpo é lido ANTES de autenticar (quem confere o token é `handleCollectionAsaasWebhook`), então a
    // leitura é limitada a 64 kB mesmo sem Content-Length: é isso que contém o risco de um corpo grande.
    const reader = request.body?.getReader();
    if (!reader) return Response.json({ ok: false }, { status: 400 });
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      size += chunk.value.byteLength;
      if (size > 64_000) { await reader.cancel(); return Response.json({ ok: false }, { status: 413 }); }
      chunks.push(chunk.value);
    }
    const result = await handleCollectionAsaasWebhook({ db: deps.db, secretKey: deps.secretKey, now: () => deps.clock.now() }, org, token, Buffer.concat(chunks).toString("utf8"));
    return Response.json(result.body, { status: result.status });
  } catch (error) {
    // Só o tipo e o código do erro: a mensagem pode trazer pedaço do corpo ou do token.
    const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "-";
    process.stderr.write(`[panel] asaas-recupera webhook failed: ${error instanceof Error ? error.name : "unknown"} code=${code}\n`);
    return Response.json({ ok: false }, { status: 503 });
  }
}

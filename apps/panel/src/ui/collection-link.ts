/**
 * O link da cobrança do Recupera vai para um `href`: só https no host de fatura do sandbox do Asaas.
 * O servidor já filtra; a tela confere de novo, porque `javascript:` num `href` executa ao clicar.
 */
export function chargeHref(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "sandbox.asaas.com" && url.username === "" && url.password === "" ? url.href : null;
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

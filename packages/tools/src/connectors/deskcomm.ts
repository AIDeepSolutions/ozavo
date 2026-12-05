import { consumeSendPermit, type SendPermit } from "@ozavo/core";
import { safeFetch, type SafeFetchOptions, type SafeResponse } from "../net/safe-fetch";
import { connectorBody, connectorHeaders } from "./http-request";
import type { HttpConnector, WhatsAppMessage } from "./whatsapp";

/**
 * Envio pelo DeskcommCRM.
 *
 * O contrato da API do DeskcommCRM para receber mensagens de fora ainda precisa ser confirmado.
 * Até lá este conector fala o mesmo formato do conector `webhook` (POST JSON com Bearer) na URL
 * que o operador cadastrou, e nenhum endpoint do Deskcomm é presumido aqui. Confirmado o
 * contrato, só este arquivo muda.
 */
export async function sendViaDeskcomm(connector: HttpConnector, message: WhatsAppMessage, permit: SendPermit, net: SafeFetchOptions): Promise<SafeResponse> {
  consumeSendPermit(permit, "whatsapp", connector.organizationId, message.to);
  const body = connectorBody(message);
  return safeFetch(connector.url, { method: "POST", headers: connectorHeaders(connector.token, message), body }, net);
}

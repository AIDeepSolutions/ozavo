import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import FunnelPage from "./page";
vi.mock("../../../ui/api", () => ({
 api: vi.fn(),
 useApi: () => ({data:{ items:[],contacts:2,enrolled:1,losses:{preço:1},csv:"example",stages:[{stage:"new",count:1,reached:2,conversion:null},{stage:"enrolled",count:1,reached:1,conversion:0.5}]},reload:vi.fn()}),
}));
describe("funnel screen", () => {
 it("renders counts, conversion, loss reasons, date/source filters, CSV export and import preview", () => {
  const html = renderToStaticMarkup(createElement(FunnelPage));
  for (const text of ["Funil de oportunidades","Contatos únicos","Matrículas confirmadas","50%","preço","Criadas desde","Criadas até","Origem (exata)","Exportar CSV","Validar prévia","Baixar modelo CSV"]) expect(html).toContain(text);
  expect(html.match(/type="date"/g)).toHaveLength(2);
 });
});

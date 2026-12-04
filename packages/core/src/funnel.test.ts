import { describe, expect, it } from "vitest";
import { parseFunnelCsv, canTransition, funnelCsv } from "./funnel";
const header = "nome,telefone,email,identificador,origem,estagio,interesse,ultimo_contato,base_contato,situacao,motivo_perda";
describe("funnel states", () => {
  it("accepts adjacent steps and alternate states, rejects jumps and terminal exits", () => {
    expect(canTransition("new", "contacted")).toBe(true);
    expect(canTransition("scheduled", "no_show")).toBe(true);
    expect(canTransition("new", "enrolled")).toBe(false);
    expect(canTransition("opt_out", "contacted")).toBe(false);
    expect(canTransition("enrolled", "new")).toBe(false);
  });
});
describe("funnel CSV", () => {
  it("normalizes phones and finds invalid and duplicate rows, including quoted fields", () => {
    const rows = parseFunnelCsv(`${header}\n"Pessoa, Teste",(31) 99999-0000,,x,site,new,curso,,consentimento,active,\nOutra,+5531999990000,,y,site,new,,,consentimento,active,\nInválido,abc,,,site,new,,,consentimento,active,`);
    expect(rows.map(r => r.status)).toEqual(["ready", "duplicate_file", "invalid"]);
    expect(rows[0]?.data?.phone).toBe("+5531999990000");
    expect(rows[0]?.data?.name).toBe("Pessoa, Teste");
  });
  it("identifies opt-out and rejects bad mapping, malformed CSV and oversized files", () => {
    expect(parseFunnelCsv(`${header}\nTeste,31999990000,,,site,new,,,consentimento,opt_out,`)[0]?.status).toBe("opt_out");
    expect(() => parseFunnelCsv("telefone\n31999990000")).toThrow();
    expect(() => parseFunnelCsv(`${header}\n"unterminated`)).toThrow();
    expect(() => parseFunnelCsv(`${header}\n${Array(1501).fill('x').join('\n')}`)).toThrow();
  });
  it("accepts 1,500 rows with reordered columns and semicolon CSV", () => {
    const csv = `${header}\n${Array.from({length:1500},(_,i) => `Fictício,+55319999${String(i).padStart(5,"0")},,,site,new,,,consentimento,active,`).join("\n")}`;
    expect(parseFunnelCsv(csv)).toHaveLength(1500);
    const reordered = "telefone,nome,email,identificador,origem,estagio,interesse,ultimo_contato,base_contato,situacao,motivo_perda\n31999990000,Fictício,,,site,new,,,consentimento,active,";
    expect(parseFunnelCsv(reordered)[0]?.data?.name).toBe("Fictício");
    expect(parseFunnelCsv(`${header.replaceAll(",",";")}\r\nTeste;31999990000;;;site;new;;;consentimento;active;`)[0]?.status).toBe("ready");
  });
  it("escapes CSV formula injection and quotes", () => {
    expect(funnelCsv([["=SUM(A1)", 'a"b', "linha\nnova"]])).toBe('"\'=SUM(A1)","a""b","linha\nnova"');
  });
});

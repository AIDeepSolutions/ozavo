// dono: @DeskLabs-OpenSource/maintainers
// motivo: a decisão da Fase 4 proíbe identificar pessoas pela voz; a cerca impede introdução silenciosa.
// revisar em: 2027-06-02
import { describe, expect, it } from "vitest";
import { REPO_ROOT, expectClean, fixture, isSource, listFiles, read } from "./_lib";

// Nomes normalizados cobrem camelCase, snake_case, hífens e grafias em português/inglês.
const FORBIDDEN = /voiceprints?|speaker(?:identification|verification|recognition|embeddings?)|voice(?:biometrics?|identification|verification|recognition|embeddings?)|biometri(?:avocal|adevoz|avoz)|impress(?:aovocal|oesvocais)|identifica(?:caopelavoz|caoporvoz)|resemblyzer|speechbrain|pyannote/;
function check(root: string): string[] {
  const files = listFiles(root, ".", file => isSource(file) || /(?:package\.json|pnpm-lock\.yaml|requirements[^/]*\.txt|pyproject\.toml)$/.test(file) || /\.(py|sql|sh|ya?ml|json)$/.test(file));
  return files.filter(file => !file.startsWith("fences/") && !/^apps\/panel\/src\/i18n\//.test(file)).flatMap(file => {
    const normalized = `${file}\n${read(root, file)}`.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[\s_-]/g, "");
    return FORBIDDEN.test(normalized) ? [`${file}: identificação ou biometria de voz proibida`] : [];
  });
}

describe("no-voice-biometrics", () => {
  it("não permite biometria de voz em código ou dependências", () => {
    expectClean(check(REPO_ROOT), "Remova a identificação biométrica de voz. Transcrição e síntese de fala não identificam o interlocutor e continuam permitidas.");
  });
  it("reprova implementação e dependência proibidas, aceita transcrição e síntese", () => {
    const violations = check(fixture("no-voice-biometrics"));
    expect(violations).toEqual([
      "apps/voice/src/identify.ts: identificação ou biometria de voz proibida",
      "package.json: identificação ou biometria de voz proibida",
    ]);
  });
});

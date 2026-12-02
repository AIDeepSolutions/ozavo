// dono: @DeskLabs-OpenSource/maintainers
// motivo: a decisão da Fase 4 proíbe identificar pessoas pela voz; a cerca impede introdução silenciosa.
// revisar em: 2027-06-02
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT, expectClean, fixture, isSource, listFiles, read } from "./_lib";

// Nomes normalizados cobrem camelCase, snake_case, hífens e grafias em português/inglês.
const FORBIDDEN = /(?:identify|verify|recognize|enroll)(?:speaker|voice)|(?:speaker|voice)enroll(?:ment)?|voiceprofile|voiceprints?|speaker(?:identification|verification|recognition|embeddings?)|voice(?:biometrics?|identification|verification|recognition|embeddings?)|biometri(?:avocal|adevoz|avoz)|impress(?:aovocal|oesvocais)|identifica(?:caopelavoz|caoporvoz)|resemblyzer|speechbrain|pyannote/;
// Limites de identificador evitam confundir usedVector (busca textual) com dvector.
const FORBIDDEN_MODEL = /(?:^|[^a-z0-9])(?:ecapa[_-]?tdnn|[xdi][_-]?vector|pveagle|wespeaker)/i;
function check(root: string): string[] {
  const files = listFiles(root, ".", file => isSource(file) || /(?:^|\/)Dockerfile(?:\.[^/]+)?$/.test(file) || /(?:package\.json|pnpm-lock\.yaml|requirements[^/]*\.txt|pyproject\.toml)$/.test(file) || /\.(py|sql|sh|ya?ml|json)$/.test(file));
  return files.filter(file => !file.startsWith("fences/") && !/^apps\/panel\/src\/i18n\//.test(file)).flatMap(file => {
    const text = `${file.replace(/\//g, "")}\n${read(root, file)}`;
    const identifiers = text.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
    const normalized = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[\s_-]/g, "");
    return FORBIDDEN.test(normalized) || FORBIDDEN_MODEL.test(identifiers) ? [`${file}: identificação ou biometria de voz proibida`] : [];
  });
}

describe("no-voice-biometrics", () => {
  it("não permite biometria de voz em código ou dependências", () => {
    expectClean(check(REPO_ROOT), "Remova a identificação biométrica de voz. Transcrição e síntese de fala não identificam o interlocutor e continuam permitidas.");
  });
  it.each([
    ["Dockerfile", "RUN pip install resemblyzer speechbrain pyannote.audio"],
    ["deploy/Dockerfile.voice", "RUN pip install resemblyzer"],
    ["apps/voice/biometrics.ts", "export const enabled = true;"],
    ...["identifySpeaker", "verifySpeaker", "recognizeSpeaker", "enrollSpeaker", "identifyVoice", "verifyVoice", "recognizeVoice", "enrollVoice", "voiceEnrollment", "speakerEnrollment", "voiceProfileClient", "ecapa_tdnn", "xvector", "dvector", "ivector", "pveagle", "wespeaker"].map(name => ["apps/voice/src/probe.ts", `export const ${name} = true;`]),
  ])("reprova falso negativo em %s: %s", (file, content) => {
    const root = fixture("no-voice-biometrics");
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
    expect(check(root)).toContain(`${file}: identificação ou biometria de voz proibida`);
  });
  it("reprova implementação e dependência proibidas, aceita transcrição e síntese", () => {
    const violations = check(fixture("no-voice-biometrics"));
    expect(violations).toEqual([
      "apps/voice/src/identify.ts: identificação ou biometria de voz proibida",
      "package.json: identificação ou biometria de voz proibida",
    ]);
  });
});

// Everything Gemini can both interpret live and read aloud.
const CODES = `af ak sq am ar hy az eu be bn bg my ca zh-Hans zh-Hant hr cs da nl en et fil fi fr gl ka de el gu ha
he hi hu is id it ja jv kn kk km rw ko lo lv lt mk ms ml mr mn ne nb fa pl pt-BR pt-PT pa ro ru sr sd si sk sl es
su sw sv ta te th tr uk ur uz vi zu`.split(/\s+/);

const names = new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' });
const NO_SPACES = new Set(['zh', 'ja', 'th', 'lo', 'km', 'my']);

export const base = (code) => (code ?? '').split('-')[0].toLowerCase();
export const same = (a, b) => base(a) === base(b);

// "Portuguese", for tight spots.
export const shortName = (code) => (base(code) === 'nb' ? 'Norwegian' : names.of(base(code)));
// "Portuguese (Brazil)", for the pickers.
export const fullName = (code) => (code.includes('-') ? names.of(code) : shortName(code));

export const LANGUAGES = CODES
  .map((code) => ({ code, name: fullName(code) }))
  .sort((a, b) => a.name.localeCompare(b.name, 'en'));

// Finds the listed code for whatever a model or browser calls a language.
export function matchLanguage(code) {
  if (!code) return null;
  const alias = { no: 'nb', tl: 'fil', iw: 'he', in: 'id' }[base(code)] ?? code;
  const exact = CODES.find((c) => c.toLowerCase() === alias.toLowerCase());
  return exact ?? { pt: 'pt-BR', zh: 'zh-Hans' }[base(alias)] ?? CODES.find((c) => same(c, alias)) ?? null;
}

export const joinSentences = (list, code) => list.filter(Boolean).join(NO_SPACES.has(base(code)) ? '' : ' ');

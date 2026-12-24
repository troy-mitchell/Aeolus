// Masks credentials in text for people and work records. It recognizes known
// shapes, replaces the credential alone and keeps every other character. A
// credential without a known shape or label stays visible.
//
// The rules follow agent/redact.py and its helper modules of Hermes Agent,
// https://github.com/NousResearch/hermes-agent, commit
// 82c4cc63358bcd99e36711ad8a3f100f6f3588aa. Copyright (c) 2025 Nous Research,
// MIT License, see redact.LICENSE. Differences from it carry a comment that
// starts with "Unlike Hermes".

export const mask = "***";
// Stands for a star of a mask while a caller still changes the text around it.
export const star = "\ufdd0";

type Span = [start: number, end: number];

function* matches(pattern: RegExp, text: string) {
  pattern.lastIndex = 0;
  for (let found; (found = pattern.exec(text));) {
    if (!found[0]) pattern.lastIndex++;
    yield found;
  }
}

function matchAt(pattern: RegExp, text: string, at: number) {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

// --- Text without the characters that can split a credential ---

// `at` maps each character of `text` to its place in the source.
type View = { text: string; at?: Uint32Array };

// Terminal sequences, invisible characters and Markdown emphasis. An escaped
// star is a literal one, and three stars are a mask.
const noise =
  /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|\u001b(?:[ -/]+[0-~]|[NO][^\u0000-\u001f\u007f]|[78=>M])|(?![\t\n\r])[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2028-\u202f]|\\\*|\\(?=[~_[\]\\])|\*+|~~|\ufdd0/gu;

function view(source: string): View {
  const at = new Uint32Array(source.length);
  let text = "",
    from = 0;
  const keep = (start: number, end: number, value: string) => {
    for (let i = start; i < end; i++) at[text.length + i - start] = i;
    text += value;
  };
  for (const { 0: raw, index } of matches(noise, source)) {
    keep(from, index, source.slice(from, index));
    from = index + raw.length;
    if (raw === "\\*" || raw === star) keep(from - 1, from, "*");
    else if (raw.startsWith(mask)) keep(index, index + 3, mask);
  }
  if (!from) return { text: source };
  keep(from, source.length, source.slice(from));
  return { text, at };
}

function unbroken(text: string) {
  const at = new Uint32Array(text.length);
  let joined = "",
    from = 0;
  const keep = (end: number) => {
    for (let i = from; i < end; i++) at[joined.length + i - from] = i;
    joined += text.slice(from, end);
  };
  for (const { index } of matches(/[\t\n\r]/g, text)) {
    keep(index);
    from = index + 1;
  }
  keep(text.length);
  return { text: joined, at };
}

function source({ at }: View, [start, end]: Span): Span {
  return at ? [at[start], at[end - 1] + 1] : [start, end];
}

// --- Tokens with a known prefix ---

const body = (prefixes: string, chars: string, least: number) =>
  prefixes
    .split(" ")
    .map(
      (prefix) =>
        `${prefix}[A-Za-z0-9${chars}]{${least},}(?![A-Za-z0-9${chars.replace(/[^_-]/g, "")}])`,
    );
const prefixed = [
  // A dot can separate two parts of a key but never ends it.
  String.raw`sk-[A-Za-z0-9_-](?:\.?[A-Za-z0-9_-]){9,}(?![A-Za-z0-9_-])`,
  ...body("ctx7sk- fal_ bb_live_ pypi-", "_-", 10),
  ...body("github_pat_", "_", 10),
  ...body("ghp_ gho_ ghu_ ghs_ ghr_ pplx- fc- hf_ r8_ npm_", "", 10),
  ...body("dop_v1_ doo_v1_ exa_ gsk_ syt_ retaindb_ hsk-", "", 10),
  ...body("mem0_ brv_ ntn_ rk_live_", "", 10),
  ...body("sk_", "_", 10),
  ...body(String.raw`xapp-\d+-`, "-", 10),
  ...body("xoxd-", "%+/=-", 10),
  ...body("xox[a-eprs]-", "-", 10),
  ...body("AIza", "_-", 30),
  ...body("GOCSPX-", "_-", 8),
  ...body(String.raw`ya29\.(?:[a-z]\.)? 1//0`, "_-", 20),
  ...body(String.raw`AQ\.`, "_-", 40),
  ...body("gAAAA", "_=-", 20),
  String.raw`AKIA[A-Z0-9]{16}(?![A-Za-z0-9])`,
  // A bare key ID counts too unless it reads as a name or a call in code.
  String.raw`SG\.(?:[A-Za-z0-9_-]{22,}\.[A-Za-z0-9_-]{10,}|(?![a-z0-9_]{22,}(?![A-Za-z0-9_-]))(?![A-Z0-9_]{22,}(?![A-Za-z0-9_-]))[A-Za-z0-9_-]{22,}(?!\())(?![A-Za-z0-9_-])`,
  ...body("am_(?:org_)?", "", 20),
  ...body("tvly-(?:[A-Za-z0-9]{1,8}-){0,3}", "", 10),
  ...body("xai- fw- fw_ fpk_", "", 30),
  ...body("glpat- gloas- gldt- glcbt- glptt- glft- glimt-", "_-", 10),
  ...body("glagent- glsoat- glffct- glwt- GR1348941", "_-", 10),
  String.raw`glrtr?-(?:\.?[A-Za-z0-9_-]){10,}(?![A-Za-z0-9_-])`,
  String.raw`glsa_[A-Za-z0-9]{10,}(?:_[A-Fa-f0-9]{8})?(?![A-Za-z0-9])`,
  String.raw`glc_eyJ[A-Za-z0-9+/]{29,}={0,3}(?![A-Za-z0-9])`,
  ...body("pk-lf-", "-", 8),
];
const token = new RegExp(`(?<![A-Za-z0-9])(?:${prefixed.join("|")})`, "g");

// A long run without a separator that mixes letter cases or digits.
function opaque(value: string) {
  return (value.match(/[A-Za-z0-9]{16,}/g) ?? []).some(
    (run) => !/^(?:[a-z]+|[A-Z]+|\d+)$/.test(run),
  );
}

// `backup-sk-learn-config` is a name. A key inside a name has an opaque body.
// Unlike Hermes, `sk_` always needs one: it also starts the socket functions
// of the Linux kernel, as in `sk_buff_head_init`.
function named(text: string, at: number, value: string) {
  return (
    (/^sk_(?!live_|test_)/.test(value) || /[-_]/.test(text[at - 1] ?? "")) &&
    !/^(?:GOCSPX-|ya29\.|1\/\/0)/.test(value) &&
    !opaque(value)
  );
}

function* tokens(text: string): Generator<Span> {
  let from = 0;
  for (let found; (found = matchAt(token, text, from));) {
    from = found.index + found[0].length;
    yield [found.index, from];
    // Another key can start inside this match and run past its end.
    let at = found.index + 1;
    for (let inner; (inner = matchAt(token, text, at));) {
      if (inner.index >= from) break;
      at = inner.index + inner[0].length;
      if (at > from) {
        yield [inner.index, at];
        break;
      }
    }
  }
}

function* prefixedTokens(shown: View): Generator<Span> {
  const { text } = shown;
  const whole = [...tokens(text)].filter(
    ([start, end]) => !named(text, start, text.slice(start, end)),
  );
  for (const span of whole) yield source(shown, span);
  if (!/[\t\n\r]/.test(text)) return;
  // A line break or a tab can split a token as well. A line that holds a
  // whole token never takes the next one with it. Unlike Hermes, there is one
  // break and both parts have an opaque body together: `fc-list` can end one
  // line and a long word can start the next.
  const joined = unbroken(text);
  let next = 0;
  for (const [start, end] of tokens(joined.text)) {
    const from = joined.at[start],
      to = joined.at[end - 1] + 1;
    while (next < whole.length && whole[next][1] <= from) next++;
    if (next < whole.length && whole[next][0] < to) continue;
    const parts = text.slice(from, to).split(/[\t\n\r]+/, 3);
    const value = joined.text.slice(start, end).replace(/=+$/, "");
    if (parts.length !== 2 || value.includes("=") || text[to] === "=") continue;
    if (opaque(value) && !named(text, from, parts[0]))
      yield source(shown, [from, to]);
  }
}

// --- Private keys ---

const armor = /-----(BEGIN|END)[A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g;
const gap = String.raw`(?:\s|\\r|\\n)+`;
// A line of hexadecimal digits is a digest and never a line of a key.
const line = String.raw`(?![0-9A-Fa-f]+(?![A-Za-z0-9+/=]))[A-Za-z0-9+/=]{16,}(?![A-Za-z0-9+/=])`;
// The last line can be cut off, at the end of the text or of its code block.
const keyBody = new RegExp(
  String.raw`(?:${gap}[A-Za-z][A-Za-z-]{0,30}: [^\r\n\\]{0,200}(?=[\r\n\\])){0,4}(?:${gap}${line})+(?:${gap}[A-Za-z0-9+/]{0,15}(?:={1,2}|(?=\s*(?:$|\x60))))?`,
  "y",
);
const keyLine = /^(?![0-9A-Fa-f]+$)[A-Za-z0-9+/=]{16,}$/;

function* privateKeys(text: string): Generator<Span> {
  if (text.includes("PRIVATE KEY")) {
    const found = [...matches(armor, text)];
    for (let i = 0; i < found.length; i++) {
      const { index, 0: raw, 1: side } = found[i];
      const end = index + raw.length;
      const next = found[i + 1];
      if (side === "BEGIN" && next?.[1] === "END") {
        yield [index, next.index + next[0].length];
        i++;
      } else if (side === "BEGIN") {
        // The end is cut off.
        const rest = matchAt(keyBody, text, end);
        if (rest) yield [index, end + rest[0].length];
      } else {
        const from = bodyBefore(text, index, found[i - 1]?.index ?? 0);
        if (from < index) yield [from, end];
      }
    }
  }
  for (const { 0: raw, index } of matches(
    /LS0tLS1CRUdJTi[A-Za-z0-9+/=]{60,}/g,
    text,
  )) {
    const head = Buffer.from(raw.slice(0, 88), "base64").toString("latin1");
    if (/^-----BEGIN[^]*PRIVATE KEY/.test(head))
      yield [index, index + raw.length];
  }
  for (const { 0: raw, 1: label, index } of matches(
    /(?<![\w-])(Private-Lines:[ \t]*\d+)(?:(?:\s|\\r|\\n)+(?:\d+[|:\t][ \t]*)?[A-Za-z0-9+/=]{16,})+/g,
    text,
  ))
    yield [
      index + raw.length - raw.slice(label.length).trimStart().length,
      index + raw.length,
    ];
  for (const { 0: raw, index } of matches(
    /AGE-SECRET-KEY-1[0-9A-Z]{20,}/g,
    text,
  ))
    yield [index, index + raw.length];
}

// The lines of a key whose beginning is cut off. The last one can be short,
// but then only a whole line before it tells it from a word.
function bodyBefore(text: string, end: number, limit: number) {
  const between = /[\s\\]/;
  let from = end;
  for (let at = end, last = true; ; last = false) {
    while (at > limit && between.test(text[at - 1])) at--;
    const stop = at;
    while (at > limit && !between.test(text[at - 1])) at--;
    let row = text.slice(at, stop);
    // An escaped line break leaves its letter at the start of the next line.
    if (text[at - 1] === "\\") row = row.replace(/^[rn]/, "");
    if (keyLine.test(row)) from = at;
    else if (!last || !/^[A-Za-z0-9+/]{1,15}={0,2}$|^={1,2}$/.test(row))
      return from;
  }
}

// --- Tokens without a prefix ---

const tail = String.raw`(?![A-Za-z0-9_-]|\.[A-Za-z0-9_-])`;
const shapes = [
  // JSON Web Token.
  /()eyJ[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_=-]{4,}){0,2}/g,
  // Zhipu.
  new RegExp(
    String.raw`()(?<![A-Za-z0-9_.-])[0-9a-f]{32}\.[A-Za-z0-9]{16,}${tail}`,
    "g",
  ),
  // Telegram. The part before the colon is the public ID of the bot.
  /((?:(?<![A-Za-z_\d])|(?<=\\[nrtbfv]|\\u[\da-fA-F]{4}|%[\da-fA-F]{2}))(?:bot)?\d{8,}:)[-A-Za-z0-9_]{30,}/g,
  /((?<![A-Za-z0-9_])Bearer\s+)[A-Za-z0-9._~+/-]{20,}=*/gi,
  // Addresses that accept a message from anybody who knows them.
  /(https?:\/\/hooks\.slack(?:-gov)?\.com\.?(?::\d+)?\/(?:workflows\/[A-Z0-9]+\/[A-Z0-9]+\/\d+|(?:services|workflows|triggers)\/[A-Z0-9]+\/[A-Z0-9]+)\/)(?!\d+\/)[A-Za-z0-9]{8,}/gi,
  /(https?:\/\/(?:canary\.|ptb\.|www\.)?discord(?:app)?\.com\.?(?::\d+)?\/api\/(?:v\d+\/)?webhooks\/\d+\/)[\w-]{8,}/gi,
  /(https?:\/\/[A-Za-z0-9.-]{0,253}(?:webhook\.office\.com\.?(?::\d+)?\/webhookb2|outlook\.office\.com\.?(?::\d+)?\/webhook)\/)[\w@/%+=-]{8,}/gi,
];
const discord = new RegExp(
  String.raw`(?=(mfa\.[A-Za-z0-9_-]{84}|[MNO][A-Za-z0-9_-]{22,27}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,})${tail})`,
  "g",
);

function* shapedTokens(text: string): Generator<Span> {
  for (const shape of shapes)
    for (const found of matches(shape, text))
      yield [found.index + found[1].length, found.index + found[0].length];
  for (const { 1: value, index } of matches(discord, text)) {
    // The first part of a Discord token is the number of its user.
    const user = Buffer.from(value.split(".", 1)[0], "base64").toString(
      "latin1",
    );
    if (
      value.startsWith("mfa.")
        ? !/[\w.-]/.test(text[index - 1] ?? "")
        : /^\d{17,20}$/.test(user)
    )
      yield [index, index + value.length];
  }
}

// --- Names and values ---

const word =
  /(?:api|auth|access|refresh|session|secret)[ _.\\-]?(?:key|token)|token|secret|passwd|password|pass|pw|credential|auth|key/gi;
const strongWord =
  /(?:api|auth|access|refresh|session|id|bearer)[ _.\\-]?(?:key|token)|key[ _.\\-]?material|secret|passwd|password|pass|pw|credential|auth|bearer/gi;
const passwordWord = /passwd|password|pass|pw/gi;
const fieldWord =
  /api[ _.-]?key|token|secret|passwd|password|credential|client[ _.-]?key[ _.-]?data|(?:private|signing|encryption|master|hmac)[ _.-]?key/gi;
const configWord =
  /api[ _.-]?key|token|secret|passwd|password|credential|auth/i;

const letter = (char: string | undefined) => /^[a-z]$/i.test(char ?? "");
const upper = (char: string | undefined) => /^[A-Z]$/.test(char ?? "");
const lower = (char: string | undefined) => /^[a-z]$/.test(char ?? "");

// A word counts at its own boundary, as in `client_secret`, `clientSecret`
// and `APITokens`, but not in `secretary` or `KEYBOARD`.
function starts(name: string, at: number) {
  const before = name[at - 1];
  return (
    !letter(before) ||
    (upper(name[at]) &&
      (lower(before) || (upper(before) && lower(name[at + 1]))))
  );
}
function ends(name: string, at: number, plural = true): boolean {
  const after = name[at];
  return (
    !letter(after) ||
    (upper(after) && lower(name[at - 1])) ||
    (plural && /s/i.test(after) && ends(name, at + 1, false))
  );
}
function has(name: string, words: RegExp) {
  for (const { 0: found, index } of matches(words, name))
    if (starts(name, index) && ends(name, index + found.length)) return true;
  return false;
}
// No other word ends in "password", so `dbpassword` counts too.
function passwordName(name: string) {
  for (const { 0: found, index } of matches(/passwd|password/gi, name))
    if (ends(name, index + found.length)) return true;
  return /^(?:PGPASSWORD|MYSQL_PWD|SSHPASS)$/i.test(name);
}

const qualifiers =
  /^(?:secret|private|signing|encryption|encrypt|master|hmac|symmetric|access)$/;
// `signing_key` and `privateKey` name a credential, `public_key` does not.
function qualifiedKey(name: string) {
  const words = name
    .replace(/(?<=[a-z0-9])(?=[A-Z])/g, "_")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return (
    words.length > 1 &&
    words.at(-1) === "key" &&
    words.some((part) => qualifiers.test(part))
  );
}

const fieldName =
  /^(?:api_?key|token|secret|password|pgpassword|mysql_pwd|sshpass|access_token|refresh_token|auth_token|bearer|secret_value|raw_secret|secret_input|key_material|client[_.-]?key[_.-]?data|[\w.-]*(?:secret|private|signing|encryption|encrypt|master|hmac|symmetric|access)[_.-]?key)$/i;
// Names like `UserPassword` or `clientApiKey`. `token_count` is about one.
const secretField = (name: string) =>
  /(?:api_?key|token|secret|password|passwd|credentials?)$|^(?:private_key|authorization|bearer|secret_value|raw_secret|secret_input|key_material)$/i.test(
    name,
  ) || qualifiedKey(name);
const withoutValue = (name: string) => name.replace(/[_.-]?value$/i, "");

// Unlike Hermes, a value of the kernel configuration is a setting as well.
const setting = /^(?:true|false|yes|no|on|off|null|none|y|n|m)$/i;
const lookup = /^(?:os\.(?:getenv|environ)|process\.env|\$ENV\{)/;
const variable = String.raw`\$(?:\{[A-Za-z_]\w*[^}]*\}|[A-Za-z_]\w*)`;
const location = new RegExp(
  String.raw`^(?:${variable}|\$\(|~|/)(?:[\w./:-]|${variable})*$`,
);
const placeholder =
  /^(?:<(?:[a-z][a-z_ -]*|[A-Z][A-Z_ -]*)>|\$\{?[A-Z_][A-Z0-9_]*\}?|%[A-Z_][A-Z0-9_]*%)$/;
const sample =
  /^(?:<[a-z]+(?:[ _-][a-z]+)+>|<(?:key|token|secret|password|value)>|true|false|yes|no|null|none|default)$/i;
const masked = (value: string) => /^\*{3}[^A-Za-z0-9]*$/.test(value);
// Unlike Hermes, a value in Chinese, Japanese or Korean alone is prose. No
// space separates it from a label or an option.
const prose =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u;

// Part of a path that is more likely a key which starts with a slash.
function opaquePath(value: string) {
  return value
    .split("/")
    .some(
      (part) =>
        part.length >= 16 &&
        !part.includes(".") &&
        /[a-z]/.test(part) &&
        /[A-Z]/.test(part) &&
        /\d/.test(part),
    );
}

function random(value: string) {
  if (/^[A-Fa-f0-9]{16,}$/.test(value)) return true;
  if (/^[A-Za-z0-9_./+=-]{20,}$/.test(value)) return true;
  return (
    value.length >= 12 &&
    [/[a-z]/, /[A-Z]/, /\d/].filter((kind) => kind.test(value)).length > 1
  );
}

// `password` and `client_secret` name a credential, whatever the value.
// `token` and `key` also name limits and caches, so the value decides.
function secret(name: string, value: string, checked = false) {
  if (!value || masked(value) || lookup.test(value)) return false;
  // Punctuation can follow a value in a sentence.
  const plain = value.replace(/[.,;:!?)\]}"'\x60]+$/, "");
  if (
    setting.test(plain) ||
    prose.test(plain) ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
  )
    return false;
  if (!checked && !has(name, word) && !passwordName(name)) return false;
  const password = has(name, passwordWord) || passwordName(name);
  if (
    !password &&
    location.test(plain) &&
    (plain.startsWith("$") || !opaquePath(plain))
  )
    return false;
  return (
    password ||
    has(name, strongWord) ||
    (qualifiedKey(name) && !sample.test(value)) ||
    random(value)
  );
}

// Punctuation of Chinese and Japanese text ends a value. No such text has a
// space there, so the rest of the sentence would belong to the value.
const wide = String.raw`\u2018-\u201f\u2026\u3000-\u303f\uff00-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65`;
const bareEnd = new RegExp(String.raw`[\s\x60${wide}]`, "g");
const argumentEnd = new RegExp(String.raw`[\s\x60&${wide}]`, "g");
const quotedValue: Record<string, RegExp> = {
  '"': /"((?:\\.|[^"\\\n])*)("|\\?$|(?=\n))/my,
  "'": /'((?:\\.|''|[^'\\\n])*)('|\\?$|(?=\n))/my,
  "\x60": /\x60([^\x60\n]*)(\x60|$|(?=\n))/my,
};

type Value = { start: number; end: number; text: string; quoted: boolean };

const count = (text: string, char: string) => text.split(char).length - 1;
function rowBefore(text: string, at: number) {
  const before = text.slice(Math.max(0, at - 2048), at);
  return before.slice(before.lastIndexOf("\n") + 1);
}
// The quote after `name=` can close the text that names it. A word right after
// the quote is a value anyway: a shell joins the two, and an apostrophe before
// them looks like an open quote.
const closes = (text: string, at: number) =>
  !/[A-Za-z0-9_@#%!^~/]/.test(text[at + 1] ?? "") &&
  count(rowBefore(text, at), text[at]) % 2 === 1;
// A quote inside a quoted shell command.
const nestedValue = /'\\''([^'\n]*)/y;

// Reads the value at a place. Its text is cut: a longer one is judged by its
// beginning and masked as a whole. The end of a word without a space is kept
// for the next label in it, so `a=a=a=` takes no more than one search.
function values(text: string, stop = bareEnd) {
  let from = 0,
    end = 0;
  return (at: number): Value | undefined => {
    const nested = text[at] === "'" && matchAt(nestedValue, text, at);
    if (nested) {
      const start = at + 4,
        end = start + nested[1].length;
      return { start, end, text: nested[1], quoted: true };
    }
    const quoted = quotedValue[text[at]];
    if (quoted && closes(text, at)) return;
    if (quoted) {
      const [, inner, close] = matchAt(quoted, text, at)!;
      const start = at + 1;
      let end = start + inner.length;
      // A code span ends a value whose closing quote was cut off.
      const code = close ? -1 : text.slice(start, end).indexOf("\x60");
      if (code >= 0 && count(rowBefore(text, at), "\x60") % 2)
        end = start + code;
      // So does its mask, once a caller joined the lines after it.
      if (!close && /^\*{3}\s/.test(inner)) end = start + 3;
      return { start, end, text: text.slice(start, end), quoted: true };
    }
    if (at < from || at >= end) {
      from = at;
      end = matchAt(stop, text, at)?.index ?? text.length;
    }
    if (end > at)
      return {
        start: at,
        end,
        text: text.slice(at, Math.min(end, at + 1024)),
        quoted: false,
      };
  };
}

const openers: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
// A bracket or quote that was opened before the value closes it. It belongs
// to the text around it, as in `[link](https://example.org/?token=abc)`.
function span(text: string, value: Value): Span {
  let { start, end } = value;
  if (value.quoted) return [start, end];
  const row = rowBefore(text, start);
  for (;;) {
    const found = /([)\]}"'])[.,;:!?]*$/.exec(
      text.slice(Math.max(start, end - 8), end),
    );
    if (!found) break;
    const inner = text.slice(start, end);
    const close = found[1],
      open = openers[close];
    const outside = open
      ? count(row, open) > count(row, close) &&
        count(inner, close) > count(inner, open)
      : count(row, close) % 2 === 1 && count(inner, close) % 2 === 1;
    if (!outside) break;
    end -= found[0].length;
  }
  return [start, Math.max(end, start + 1)];
}

// The start of a line, after the marks of a list, quote, heading or a line
// number. Unlike Hermes, Markdown marks count: the text can come from a model.
const lineStart =
  /^[ \t]*(?:(?:[-+•>#]+|\d+[.)])[ \t]+|\d+[|:\t-][ \t]*)*(?:\[[ xX]\][ \t]+)?["'[(]?(?:export[ \t]+)?\x60?$/;
function atLineStart(text: string, at: number) {
  const before = text.slice(Math.max(0, at - 80), at);
  const row = before.slice(before.lastIndexOf("\n") + 1);
  return (at <= 80 || row.length < before.length) && lineStart.test(row);
}

// Labels inside a URL belong to its query, which has its own rule.
function addresses(text: string) {
  const spans = [...matches(/:\/\/[^\s"'<>\x60]*/g, text)];
  let next = 0;
  return (at: number) => {
    while (
      next < spans.length &&
      spans[next].index + spans[next][0].length <= at
    )
      next++;
    return next < spans.length && spans[next].index <= at;
  };
}

const assignment =
  /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+)\x60?([ \t]*=(?![=>])[ \t]*)/g;
const assigned =
  /key|token|secret|pass|pw|cred|auth|cookie|basic|login|proxy|user/i;
const constant =
  /^(?:\(|(?:0x[\da-f]{1,8}|\d{1,5})[ul]{0,3}[,;]?$|_*[A-Z][A-Z0-9]*_[A-Z0-9_]*[,;]?$)/;
const field =
  /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+(?: key(?: data)?)?)\x60?[:：][ \t]*/gi;

// The end of a name in one kind of characters.
function ending(name: string, chars: RegExp) {
  let at = name.length;
  while (at && chars.test(name[at - 1])) at--;
  return name.slice(at);
}

// `password = value` in a configuration file. The same text can be code, so
// a bare value has to look random and end its line.
function configured(text: string, name: string, value: Value) {
  const rest = text.slice(value.end + (value.quoted ? 1 : 0)).slice(0, 160);
  const last = ending(name, /[\w-]/);
  if (value.quoted)
    return (
      /^[ \t]*(?:[;,#]|\/\/|\r?(?:\n|$))/.test(rest) &&
      value.text.toLowerCase() !== last.toLowerCase() &&
      (secretField(last.replaceAll("-", "_")) ||
        (!/\s/.test(value.text) && random(value.text)))
    );
  return (
    /^(?:[ \t]+[#;][^\n]*)?[ \t]*\r?(?:\n|$)/.test(rest) &&
    !/[([{]|;$/.test(value.text) &&
    random(value.text) &&
    !(
      /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(value.text) &&
      (value.text.includes(".") || !/\d/.test(value.text))
    )
  );
}

// An HTTP Basic pair under a name like `PROXY_LOGIN`.
function pair(name: string, value: string) {
  if (!/auth|basic|cred|login|proxy|userpass|userinfo/i.test(name)) return 0;
  const found =
    /^([A-Za-z0-9._~-]{2,}):(?!\/\/)([^\s'"/:@;,&|)\]}]+)(?![^;,&|)\]}])/.exec(
      value,
    );
  if (!found) return 0;
  const [, user, password] = found;
  return password.length < 8 ||
    !/\p{L}/u.test(password) ||
    /^[vV]?\d+(?:\.\d+)+/.test(password) ||
    /^[a-z]+(?:[.-][a-z]+)*$/.test(password) ||
    /^(?:md5|sha\d|blake2|ripemd160|crc32)/i.test(user) ||
    template(password)
    ? 0
    : user.length + 1;
}

function* assignments(text: string): Generator<Span> {
  const inAddress = addresses(text);
  const valueAt = values(text);
  const argumentAt = values(text, argumentEnd);
  let done = 0;
  for (const found of matches(assignment, text)) {
    if (found.index < done || inAddress(found.index)) continue;
    const name = found[1].slice(-128);
    if (!assigned.test(name)) continue;
    const at = found.index + found[0].length;
    const value = valueAt(at);
    if (!value) continue;
    const spaced = /[ \t]/.test(found[2]);
    // Unlike Hermes, `SCTP_AUTH_HMAC_ID_SHA1 = 1,` in C is no credential.
    if (spaced && constant.test(value.text) && !passwordName(name)) continue;
    const plain = ending(name, /[A-Za-z0-9_]/);
    const upperName = ending(name, /[A-Z0-9_]/);
    if (
      /^(?:[A-Za-z0-9]+_)*cookie$/i.test(plain) &&
      !/[?&]/.test(text[found.index - 1] ?? "")
        ? (value.text.includes("=") && !value.text.startsWith("$")) ||
          secret(
            plain.includes("_") ? "session_token" : "cookie",
            value.text,
            true,
          )
        : secret(upperName, value.text) ||
          (/_(?:key|pass|pw|token|secret|password|passwd|credential|auth)$/i.test(
            plain,
          ) &&
            secret(plain, value.text))
    ) {
      yield span(text, value);
      done = value.end;
      continue;
    }
    const user = pair(name, value.text);
    if (user) {
      yield span(text, { ...value, start: value.start + user });
      continue;
    }
    const dotted = name.includes(".");
    if (!configWord.test(name) || !(dotted || atLineStart(text, found.index)))
      continue;
    if (spaced) {
      if (configured(text, name, value) && secret(name, value.text))
        yield span(text, value);
    } else {
      const part = argumentAt(at);
      if (part && secret(name, part.text)) yield span(text, part);
    }
  }
}

function* fields(text: string): Generator<Span> {
  const inAddress = addresses(text);
  const valueAt = values(text, argumentEnd);
  for (const found of matches(field, text)) {
    const name = found[1].slice(-128);
    if (!fieldPart(name) || inAddress(found.index)) continue;
    if (!atLineStart(text, found.index)) continue;
    const at = found.index + found[0].length;
    const value = valueAt(at);
    if (!value) continue;
    const row = text
      .slice(at, at + 200)
      .split("\n", 1)[0]
      .trimEnd();
    const whole = value.quoted ? value.text : row;
    if (placeholder.test(whole) || /^\{\{.*\}\}$/.test(whole)) continue;
    if (secret(name, value.text)) yield span(text, value);
  }
}
const fieldPart = (name: string) => {
  fieldWord.lastIndex = 0;
  return fieldWord.test(name);
};

// `"name": "value"` in JSON, escaped JSON or a Python representation.
const quotedField =
  /(?<!\\)(\\*)(["'])([A-Za-z0-9_.-]{1,128})(\\*)\2\s{0,32}:\s{0,32}/g;
const numberValue = /-?\d[\d.eE+-]*(?![\w.])/y;

function* quotedFields(text: string): Generator<Span> {
  const valueAt = values(text);
  for (const found of matches(quotedField, text)) {
    const [raw, before, quote, name, escape] = found;
    const at = found.index + raw.length;
    if (escape.length > before.length) continue;
    const number = matchAt(numberValue, text, at);
    if (number) {
      if (fieldName.test(name) || secretField(withoutValue(name)))
        yield [at, at + number[0].length];
      continue;
    }
    const bytes = quote === "'" && /^b['"]/i.test(text.slice(at, at + 2));
    const value = escape
      ? escapedValue(text, at, escape + '"')
      : /["']/.test(text[at + (bytes ? 1 : 0)] ?? "")
        ? valueAt(at + (bytes ? 1 : 0))
        : undefined;
    if (value && credentialField(name, value.text, quote))
      yield [value.start, value.end];
  }
}

function escapedValue(text: string, at: number, quote: string) {
  if (!text.startsWith(quote, at)) return;
  const start = at + quote.length;
  const found = matchAt(/[^"\\\n]*/y, text, start)!;
  const end = start + found[0].length;
  return { start, end, text: found[0], quoted: true };
}

function credentialField(name: string, value: string, quote: string) {
  if (!value || masked(value) || lookup.test(value)) return false;
  if (/^(?:set-)?cookie$/i.test(name))
    return (
      (value.includes("=") && !value.startsWith("$")) ||
      secret("cookie", value, true)
    );
  if (headerName.test(name) || /^(?:proxy-)?authorization$/i.test(name))
    return !reference(value);
  if (quote === "'") return secretField(name) && !value.includes(mask);
  if (fieldName.test(name)) return secret(name, value, true);
  return (
    fieldPart(name) &&
    !placeholder.test(value) &&
    secretField(withoutValue(name)) &&
    secret(name, value)
  );
}

// --- Command lines ---

const flagNames =
  "(?:password|passwd|passphrase|pass|token|api[-_]?key|client[-_]?secret|access[-_]?key|account[-_]?key|auth[-_]?token|session[-_]?token|secret|bearer|credential)s?";
const flag = new RegExp(
  String.raw`(?:(?<![\w-])--|(?<![\w\-)}\]])-)(${flagNames})([ \t]*=|(?:[ \t]|\\\r?\n)+)(?=\S)`,
  "gi",
);
const login =
  /\b(?:docker|podman|nerdctl)[ \t]+login\b[^\n;|&]{0,512}?[ \t]-p[ \t]*(?=\S)/g;
const listedFlag = new RegExp(
  String.raw`(["'])(?:--?(${flagNames})|(?:docker|podman|nerdctl)\1[ \t]*,[ \t]*\1login\1[^\n\])]{0,512}?\1-p)\1[ \t]*,[ \t]*(?=["'])`,
  "gi",
);
// Help text and prose name the value instead of giving it.
const metavariable =
  /^(?:(?:[A-Z][A-Z_]*|[a-z]{1,8}|[a-z]{1,8}_[a-z]{1,8}|[a-z]{1,8}[A-Z][a-z]{1,8})[\]).,:;]*|[-[(<].*|[a-z][\w-]*=.*|.*(?:xxx|XXX|\.\.\.)|[^\x00-\x7f].*)$/;

// Single quotes in a shell join parts: 'it'\''s'.
const shellValue: Record<string, RegExp> = {
  '"': /"((?:\\[^]|[^"\\]){0,512})"/y,
  "'": /'((?:'\\''|[^']){0,512})'/y,
};
function shellValues(text: string) {
  const valueAt = values(text);
  return (at: number): Value | undefined => {
    const quoted = shellValue[text[at]];
    const found =
      quoted &&
      !text.startsWith("'\\''", at) &&
      !closes(text, at) &&
      matchAt(quoted, text, at);
    if (!found) return valueAt(at);
    const start = at + 1,
      end = start + found[1].length;
    return { start, end, text: found[1], quoted: true };
  };
}

function* flags(text: string): Generator<Span> {
  const valueAt = shellValues(text);
  let done = 0;
  for (const found of matches(flag, text)) {
    if (found.index < done) continue;
    const value = valueAt(found.index + found[0].length);
    if (!value || !argument(value.text)) continue;
    // Unlike Hermes, a word in another script is prose as well.
    if (
      !found[2].endsWith("=") &&
      !value.quoted &&
      metavariable.test(value.text)
    )
      continue;
    if (pathArgument(found[1], value.text)) continue;
    yield span(text, value);
    done = value.end;
  }
  for (const found of matches(login, text)) {
    const value = valueAt(found.index + found[0].length);
    if (value && argument(value.text)) yield span(text, value);
  }
  for (const found of matches(listedFlag, text)) {
    const value = valueAt(found.index + found[0].length);
    if (
      value &&
      argument(value.text) &&
      !/^-|\s/.test(value.text) &&
      !metavariable.test(value.text) &&
      !/^["'][ \t]*:/.test(text.slice(value.end, value.end + 32)) &&
      !pathArgument(found[2] ?? "password", value.text)
    )
      yield [value.start, value.end];
  }
}
// A variable, a template or a number is no credential.
const argument = (value: string) =>
  !!value && !masked(value) && !/^[$<{%=]|^\d+[.,;:)\]]*$/.test(value);
const pathArgument = (name: string, value: string) =>
  !/pass|pw/i.test(name) &&
  /^(?:\/|~|\.\.?\/)/.test(value) &&
  !opaquePath(value);

// --- HTTP headers ---

const headerNames =
  "(?:x-api-key|x-goog-api-key|api-key|apikey|x-api-token|x-auth-token|x-access-token)";
const headerName = new RegExp(`^${headerNames}$`, "i");
// The name of the scheme stays. Alone it is no credential.
const authorization = new RegExp(
  String.raw`((?:Proxy-)?Authorization:[ \t]*)(?!\\s[*+?])((?:\x60?[A-Za-z][\w.+-]*[ \t]+)?)(?!(?:bearer|basic|bot|token|digest|negotiate|ntlm|oauth)(?=[\x60)\],.;:!?]*(?:[\s"'${wide}]|$)))[^\s"'\x60${wide}]+`,
  "gi",
);
const header = new RegExp(
  String.raw`(${headerNames}[ \t]*:[ \t]*)(?:"[^"\n]+"|'[^'\n]+'|(?:[<(&;|]+(?![\s;&|<>()]|$))?(?:[^\s"';&|<>()\x60\\${wide}]|[;&|](?![\s;&|<>()]|$))+)`,
  "gi",
);
const quotedHeader = new RegExp(
  String.raw`(["'])(${headerNames}[ \t]*:[ \t]*)(?:\\.|(?!\1)[^\\\r\n])+`,
  "gi",
);
const cookiePair = String.raw`[!#$%&'*+\-.^_\x60|~0-9A-Za-z]{1,256}=(?:"[^"\r\n]*"|(?:[^\s;\\"'\x60${wide}]|'(?![\s'"\x60;&|<>()]|$))*)`;
const cookie = new RegExp(
  String.raw`(\bCookie:[ \t]*)(?:${cookiePair}(?:;[ \t]*${cookiePair})*|(?<=Set-Cookie:[ \t]*)[^\s\\"';&|<>()$\x60*=]{16,}(?![^\s;]))`,
  "gi",
);

// A value that only says where the credential is: a variable, a template, a
// placeholder or a command that reads a stored secret by its name.
const path = String.raw`[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*`;
const nameReference = new RegExp(
  String.raw`^(?:\\?\$\{(?:env:)?${path}\}|\$[A-Z_][A-Z0-9_]*|\$env:[A-Za-z_]\w*|\{[A-Za-z_][\w.]*\}|%(?:\([A-Za-z_]\w*\))?s|%[A-Z_][A-Z0-9_]*%|(?:\$env|process\.env|import\.meta\.env)\.[A-Za-z_]\w*)[\x60)\]},;]*(?![^\s"'])`,
);
const expression = new RegExp(
  String.raw`^(?:\$\((?:cat|printenv|op read|op item get|pass show|gopass show|gcloud secrets versions access|gcloud auth(?: application-default)? print-(?:access|identity)-token|gh auth token|vault kv get|vault read|vault print token|security find-(?:generic|internet)-password|secret-tool lookup)(?![\w.-])[^()<>|&;\x60=\n]{0,256}\)|\{\{\s*\.?${path}(?:\[\s*["'\w.-]+\s*\])*(?:\s*\|\s*${path})*\s*\}\}|<[A-Za-z][\w.-]*>)[\x60)\]},;]*(?![^\s"'])`,
);
function reference(value: string) {
  const text = value.trim().replace(/^["']/, "");
  if (nameReference.test(text)) return true;
  const found = expression.exec(text);
  return (
    !!found &&
    !(found[0].match(/[A-Za-z0-9]{8,}/g) ?? []).some(
      (run) => run.length >= 16 || /\d/.test(run),
    )
  );
}

function* headers(text: string): Generator<Span> {
  for (const { 0: raw, 2: name, index } of matches(quotedHeader, text)) {
    const value = raw.slice(1 + name.length);
    if (!masked(value) && !reference(value))
      yield [index + 1 + name.length, index + raw.length];
  }
  for (const pattern of [authorization, header, cookie])
    for (const found of matches(pattern, text)) {
      const end = found.index + found[0].length;
      let start =
        found.index +
        found[1].length +
        (pattern === authorization ? found[2].length : 0);
      if (
        masked(text.slice(start, end)) ||
        reference(text.slice(start, start + 512))
      )
        continue;
      const quoted = pattern === header && /["']/.test(text[start]);
      if (quoted) yield [start + 1, end - 1];
      else
        yield span(text, { start, end, text: "", quoted: pattern === cookie });
    }
}

// --- URLs and connection strings ---

const template = (value: string) =>
  /^\{.*\}$/.test(value) ||
  placeholder.test(value) ||
  /^(?:password|passwd|pass|pw|pwd|secret|token)$/i.test(value);

const parameterName =
  /^(?:access_token|refresh_token|id_token|token|api_key|apikey|client_secret|password|pwd|auth|jwt|session|secret|key|code|signature|x_amz_signature|x_goog_signature|sig|usertoken)$/;
function sensitiveParameter(name: string) {
  let plain = name;
  try {
    for (let i = 0; i < 3 && /[%+]/.test(plain); i++)
      plain = decodeURIComponent(plain.replaceAll("+", " "));
  } catch {
    // Judge a name with a broken escape as it is.
  }
  plain = plain.replaceAll("-", "_");
  return (
    parameterName.test(plain.toLowerCase()) ||
    fieldName.test(plain) ||
    secretField(withoutValue(plain))
  );
}

const userinfo =
  /((?:(?<![A-Za-z0-9+.-])([A-Za-z][A-Za-z0-9+.-]{0,30}):)?\/\/)([^/\s?#"<>\x60]+)@/g;
const database =
  /((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/)([^:/?#\s]*):(?!\d{1,5}\/)((?:[^@\s:]|:(?!\/\/))+)@/gi;
const run = new RegExp(String.raw`[^\s"<>\x60${wide}]+`, "g");
const parameter = new RegExp(
  String.raw`([?#&;])([A-Za-z0-9_.~+%-]+)=((?:[^#&;\s"'<>${wide}]|'(?=[A-Za-z0-9_~+%-]))+)`,
  "g",
);

function* urls(text: string): Generator<Span> {
  for (const found of matches(userinfo, text)) {
    const [, before, scheme, user] = found;
    const start = found.index + before.length;
    const colon = user.indexOf(":");
    const password = colon < 0 ? "" : user.slice(colon + 1);
    if (masked(user) || template(password)) continue;
    // `git@` or `root@` alone is a name. A longer one can be a token. After
    // two slashes without a scheme, only a long password is not a comment.
    if (
      scheme
        ? password || (user.length >= 8 && !template(user))
        : password.length >= 8 &&
          !/[^\s"'=(,[\x60]/.test(text[found.index - 1] ?? " ")
    )
      yield [start, start + user.length];
  }
  for (const found of matches(database, text)) {
    const [raw, before, user, password] = found;
    if (masked(password) || (!user && placeholder.test(password))) continue;
    if (/^\{.*\}$/.test(password)) continue;
    yield [found.index + before.length, found.index + raw.length - 1];
  }
  for (const { 0: raw, index } of matches(run, text)) {
    // The parameters of an address or the whole body of a form.
    let from = raw.search(/[?#]/),
      part = raw.slice(from);
    if (from < 0) {
      if (!/^['(]*[A-Za-z_][\w.-]*=[^&]*&[A-Za-z_][\w.-]*=/.test(raw)) continue;
      from = raw.search(/[A-Za-z_]/) - 1;
      part = "&" + raw.slice(from + 1);
    }
    for (const found of matches(parameter, part)) {
      const [whole, , name, value] = found;
      if (masked(value) || reference(value) || !sensitiveParameter(name))
        continue;
      const end = index + from + found.index + whole.length;
      const start = end - value.length;
      // A password can contain a semicolon.
      const more = /pass|pwd/i.test(name)
        ? matchAt(/[^&#\s"'<>\x60]*/y, text, end)![0].length
        : 0;
      yield span(text, { start, end: end + more, text: value, quoted: false });
    }
  }
}

const azure =
  /(?<![^;,?&'"\s])(?:(AccountKey|SharedAccessKey)|SharedAccessSignature)(?:=|[ \t]*=[ \t]*(?=[A-Za-z+/]*\d)(?=[A-Za-z0-9+/]{16,}={0,2}(?![\w.(])))/gi;
const accessKey = /[^;\s'"&]+/y;
const accessSignature =
  /(?:(?!sig=)[^;\s'"&),\x60|]+&)*(?:sig=)?[^;\s'"&),\x60|]*/y;

const connectionPassword = /(?<![^\s;"'])(?:password|pwd)[ \t]*=[ \t]*/gi;
const connectionKeys = String.raw`host|server|data\s+source|address|addr|network\s+address|user\s*id|uid|user(?:name)?|database|dbname|hostaddr|initial\s+catalog|port`;
const companion = new RegExp(
  String.raw`(?<![^\s;"'])(?:${connectionKeys})[ \t]*=`,
  "i",
);
const semicolons = new RegExp(
  String.raw`;[ \t]*(?:${connectionKeys}|password|pwd|driver|encrypt|pooling|integrated\s+security|trusted_connection|trustservercertificate|sslmode|ssl\s+mode|timeout|connect(?:ion)?\s+timeout|application\s+name|search\s+path)[ \t]*=`,
  "i",
);
const formatSlot =
  /^\{\s*(?:[A-Za-z0-9_](?:[^;{}@$&#!]|![rsa](?=\s*[:}]))*)?\}$/;

function* connections(text: string): Generator<Span> {
  for (const found of matches(azure, text)) {
    const at = found.index + found[0].length;
    const value = matchAt(found[1] ? accessKey : accessSignature, text, at);
    if (value?.[0] && !masked(value[0]) && !/^[$<{%]/.test(value[0]))
      yield span(text, {
        start: at,
        end: at + value[0].length,
        text: value[0],
        quoted: false,
      });
  }
  if (!/(?:password|pwd)[ \t]*=/i.test(text)) return;
  let from = 0;
  for (const row of text.split("\n")) {
    if (companion.test(row)) {
      const parts = semicolons.test(row);
      let scanned = 0;
      for (const found of matches(connectionPassword, row)) {
        if (found.index < scanned) continue;
        const start = found.index + found[0].length;
        // `the pwd= flag` is prose. A field has a space on both sides or none.
        if (!parts && /[^ \t]=[ \t]+$/.test(found[0])) continue;
        const end = connectionEnd(row, start, parts);
        const value = row.slice(start, end);
        if (!value) continue;
        scanned = end;
        const plain = value.replace(/^["']|["']$/g, "");
        if (
          masked(plain) ||
          /^\{\*{3}\}$/.test(plain) ||
          (/^\$?\{.*\}$/.test(plain) &&
            (!parts || plain.startsWith("$") || formatSlot.test(plain)))
        )
          continue;
        const inner = /^(["']).+\1$|^\{.+\}$/.test(value) ? 1 : 0;
        yield [from + start + inner, from + end - inner];
      }
    }
    from += row.length + 1;
  }
}

// ADO.NET and ODBC double a quote or a brace to escape it, libpq uses a
// backslash. A quote that wraps the whole string ends its last value.
function connectionEnd(row: string, start: number, parts: boolean) {
  const wraps = (at: number) =>
    /["']/.test(row[at]) && /^[\s,;)\]}>/.+&|\x60]?$/.test(row[at + 1] ?? "");
  const first = row[start];
  const close = first === "{" ? "}" : first;
  let at = start;
  if (/["']/.test(first ?? "") || (parts && first === "{")) {
    for (at++; at < row.length; at++) {
      if (!parts && row[at] === "\\") at++;
      else if (row[at] === close) {
        if (!parts || row[at + 1] !== close) return at + 1;
        at++;
      }
    }
    return row.length;
  }
  for (; at < row.length && !wraps(at); at++) {
    if (parts ? /[;\r\x60]/.test(row[at]) : /[\s\x60]/.test(row[at])) break;
    if (!parts && row[at] === "\\") at++;
  }
  at = Math.min(at, row.length);
  while (parts && at > start && /[ \t]/.test(row[at - 1])) at--;
  return at;
}

// --- All rules ---

const labels = [
  assignments,
  fields,
  quotedFields,
  flags,
  headers,
  urls,
  connections,
];

function* labelled(text: string): Generator<Span> {
  for (const rule of labels) yield* rule(text);
  // A code span is a line of its own: `password: value` can stand in a
  // sentence. Text after an unclosed backtick can be one that was cut.
  let from = 0;
  for (const row of text.split("\n")) {
    if (row.includes("\x60")) {
      let at = from,
        code = false;
      for (const part of row.split(/(\x60+)/)) {
        if (part.startsWith("\x60")) code = !code;
        else if (code)
          for (const rule of labels)
            for (const [start, end] of rule(part)) yield [at + start, at + end];
        at += part.length;
      }
    }
    from += row.length + 1;
  }
}

function* found(text: string): Generator<Span> {
  const shown = view(text);
  yield* prefixedTokens(shown);
  for (const rule of [privateKeys, shapedTokens, labelled])
    for (const span of rule(shown.text)) yield source(shown, span);
}

function cover(text: string, spans: Iterable<Span>, sign: string) {
  let result = "",
    at = 0;
  const all: Span[] = [];
  for (let [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (/^[*\\\s\ufdd0]*$/.test(text.slice(start, end))) continue;
    // A mask takes the place of emphasis around the credential alone.
    while (text[start - 1] === "*" && text[end] === "*") {
      start--;
      end++;
    }
    const last = all.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else all.push([start, end]);
  }
  for (const [start, end] of all) {
    result += text.slice(at, start) + sign;
    at = end;
  }
  return result + text.slice(at);
}

/**
 * The text with a mask in place of each recognized credential. Repeating it
 * changes nothing. No part of a credential remains, not even its length.
 */
export function redact(text: string, sign = mask) {
  // A mask can put a label next to another value. Two passes settle normal
  // text, and the limit bounds the work on hostile text.
  for (let pass = 0; pass < 8; pass++) {
    const next = cover(text, found(text), sign);
    if (next === text) break;
    text = next;
  }
  return text;
}

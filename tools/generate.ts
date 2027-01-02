// Writes the parts of the app that are data of the original: texts, icons, currencies and categories.
//   bun tools/generate.ts ../spliit-upstream
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const from = process.argv[2] ?? "../spliit-upstream";
const read = (path: string) => readFileSync(join(from, path), "utf8");
const made = (name: string, realm = "shared") => `-- Made by tools/generate.ts from the original. Do not edit.\nmodule Spliit.${name}\nrealm ${realm}\n`;
const text = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
const write = (name: string, body: string) => {
  const path = `src/Spliit/${name}.tt`;
  writeFileSync(path, body);
  execFileSync(process.env.TAUTC ?? "tautc", ["fmt", "--write", path], { stdio: "inherit" });
};

// --- Texts -------------------------------------------------------------------------------------------------------

const KEYWORDS = new Set(["match", "if", "else", "let", "for", "in", "type", "view", "test", "rule", "fail", "error", "provide", "module", "import", "with", "where", "when", "key", "data", "export", "pub", "fn", "try", "catch", "struct", "domain", "opaque", "true", "false", "unreachable", "requires", "ensures", "invariant", "decreases", "fails", "uses", "foreign", "as"]);

export function field(key: string): string {
  const name = key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toLowerCase();
  return KEYWORDS.has(name) ? `${name}_` : name;
}
const typeName = (path: string[]) => path.map((p) => p.replace(/[^A-Za-z0-9]+/g, " ").replace(/(^|[ _])([A-Za-z])/g, (_, __, c) => c.toUpperCase()).replace(/[ _]/g, "")).join("");

type Node = string | { [key: string]: Node };
const structs: string[] = [];
function shape(node: Node, path: string[]): string {
  if (typeof node === "string") return "Text";
  const name = path.length === 0 ? "Words" : typeName(path);
  const fields = Object.entries(node).map(([key, child]) => `  ${field(key)}: ${shape(child, [...path, key])},`);
  structs.push(`pub struct ${name} {\n${fields.join("\n")}\n}`);
  return name;
}
function value(node: Node, path: string[]): string {
  if (typeof node === "string") return text(node);
  const name = path.length === 0 ? "Words" : typeName(path);
  return `${name} { ${Object.entries(node).map(([key, child]) => `${field(key)}: ${value(child, [...path, key])}`).join(", ")} }`;
}
const english = JSON.parse(read("messages/en-US.json")) as { [key: string]: Node };
// Parts that the pages do not read as fields.
for (const unused of ["Pwa", "Currencies"]) void unused;
shape(english, []);
write("Words", `${made("Words")}\n${structs.join("\n\n")}\n\npub let english: Words = ${value(english, [])}\n`);

// --- Languages ---------------------------------------------------------------------------------------------------

const listed = /localeLabels = \{([\s\S]*?)\}/.exec(read("src/i18n/request.ts"))![1];
const languages = [...listed.matchAll(/^\s*'?([\w-]+)'?: '([^']+)',/gm)].map((m) => ({ code: m[1], name: m[2] }));
const currencyData = JSON.parse(read("src/lib/currency-data.json")) as Record<string, Record<string, { code: string; name: string; symbol: string; decimal_digits: number }>>;
// A choice by number or word, such as `{count, plural, one {…} other {…}}`. Lithuanian has some whose keywords are translated too.
const isBroken = (message: string) => /\{\s*[^{},]+,(?!\s*(plural|select|selectordinal|number|date|time)\b)[^{},]+,/.test(message);
// A text that has no translation, or a broken one, stays English.
const merged = (base: Node, over: Node | undefined): Node =>
  typeof base === "string" ? (typeof over === "string" && !isBroken(over) ? over : base) : Object.fromEntries(Object.entries(base).map(([key, child]) => [key, merged(child, typeof over === "object" ? over[key] : undefined)]));
const weekStart = (code: string) => (new Intl.Locale(code) as unknown as { getWeekInfo(): { firstDay: number } }).getWeekInfo().firstDay % 7;
const pack = (code: string) => {
  const inside = value(merged(english, JSON.parse(read(`messages/${code}.json`))), []).replace(/(^|[ (:])([A-Z]\w*) \{/g, "$1Spliit.Words.$2 {");
  return `Spliit.Tongue.Tongue { code: ${text(code)}, week_start: ${weekStart(code)}, currencies: [${Object.values(currencyData[code]).map((c) => text(c.name)).join(", ")}], words: ${inside} }`;
};
write(
  "Tongue",
  `${made("Tongue")}
import Spliit.Words

-- A language: its texts, and the tag for dates, numbers and amounts.
pub struct Tongue {
  code: Text,
  -- 0 is Sunday.
  week_start: Int,
  -- The names of \`Spliit.CurrencyList.all\`, in that order. Empty in English.
  currencies: Array(Text),
  words: Spliit.Words.Words,
}

pub let english: Tongue = Tongue { code: "en-US", week_start: 0, currencies: [], words: Spliit.Words.english }

-- The codes, each with its own name for itself.
pub let all: Array((Text, Text)) = [
${languages.map((l) => `  (${text(l.code)}, ${text(l.name)}),`).join("\n")}
]
`,
);
write(
  "Languages",
  `${made("Languages", "server")}
import Spliit.Tongue
import Spliit.Words

${languages.filter((l) => l.code !== "en-US").map((l) => `let ${field(l.code)}: Spliit.Tongue.Tongue = ${pack(l.code)}`).join("\n\n")}

-- None for English, which the browser has already, and for a code that is not in the list.
pub fn tongue(_ code: Text) -> Option(Spliit.Tongue.Tongue)
= match code {
${languages.filter((l) => l.code !== "en-US").map((l) => `  ${text(l.code)} => Some(${field(l.code)}),`).join("\n")}
  _ => None,
}
`,
);

// --- Categories --------------------------------------------------------------------------------------------------

const migrations = ["20240108194443_add_categories", "20250308000000_add_category_donation"].map((m) => read(`prisma/migrations/${m}/migration.sql`)).join("\n");
const categories = [...migrations.matchAll(/VALUES \((\d+), '([^']+)', '([^']+)'\)/g)].map((m) => ({ id: Number(m[1]), grouping: m[2], name: m[3] }));
const iconSource = read("src/app/groups/[groupId]/expenses/category-icon.tsx");
// One icon for each group of categories, as in the monthly chart.
const groupSource = read("src/app/groups/[groupId]/stats/monthly-spending/category-utils.tsx");
const groupIconOf = new Map([...groupSource.matchAll(/case '([^']+)':\s*return <(\w+)/g)].map((m) => [m[1], m[2]]));
const iconOf = new Map([...iconSource.matchAll(/case '([^']+)':\s*return (\w+)/g)].map((m) => [m[1], m[2]]));
const groupings = [...new Set(categories.map((c) => c.grouping))];
const categoryText = (c: { grouping: string; name: string }) => `t.categories.${field(c.grouping)}.${field(c.name)}`;
write(
  "Category",
  `${made("Category")}
import Spliit.Icon
import Spliit.Words

pub struct Category {
  id: Int,
  grouping: Int,
  icon: Spliit.Icon.Icon,
}

-- In the order of the original, one grouping after the other.
pub let all: Array(Category) = [
${groupings.flatMap((g, i) => categories.filter((c) => c.grouping === g).map((c) => `  Category { id: ${c.id}, grouping: ${i}, icon: Spliit.Icon.Icon.${iconOf.get(`${c.grouping}/${c.name}`) ?? "Banknote"} },`)).join("\n")}
]

pub let groupings: Array(Int) = [${groupings.map((_, i) => i).join(", ")}]

pub fn grouping_name(_ grouping: Int, t: Spliit.Words.Words) -> Text
= match grouping {
${groupings.map((g, i) => `  ${i} => t.categories.${field(g)}.heading,`).slice(1).join("\n")}
  _ => t.categories.${field(groupings[0])}.heading,
}

pub fn grouping_icon(_ grouping: Int) -> Spliit.Icon.Icon
= match grouping {
${groupings.map((g, i) => `  ${i} => Spliit.Icon.Icon.${groupIconOf.get(g) ?? "Banknote"},`).slice(1).join("\n")}
  _ => Spliit.Icon.Icon.Banknote,
}

pub fn name(_ id: Int, t: Spliit.Words.Words) -> Text
= match id {
${categories.slice(1).map((c) => `  ${c.id} => ${categoryText(c)},`).join("\n")}
  _ => ${categoryText(categories[0])},
}

pub fn icon(_ id: Int) -> Spliit.Icon.Icon
= match id {
${categories.slice(1).map((c) => `  ${c.id} => Spliit.Icon.Icon.${iconOf.get(`${c.grouping}/${c.name}`) ?? "Banknote"},`).join("\n")}
  _ => Spliit.Icon.Icon.Banknote,
}
`,
);

// --- Icons -------------------------------------------------------------------------------------------------------

const LUCIDE = ["Pencil", "Calendar", "Users", "Link", "Receipt", "Scale", "Info", "BarChart3", "Activity", "Settings", "Share", "Plus", "Download", "Search", "XCircle", "ChevronRight", "ChevronDown", "ChevronUp", "Check", "Save", "Trash2", "Loader2", "Copy", "Star", "Archive", "Link2", "QrCode", "X", "MoreHorizontal", "FileDown", "FileJson", "ChartBarStacked", "ChartColumnStacked", "FerrisWheel", "Utensils", "Home", "HandHelping", "Bus", "PlugZap", "Camera"];
const RADIX = ["StarFilledIcon", "SunIcon", "MoonIcon", "GitHubLogoIcon"];
const names = [...new Set([...LUCIDE, ...iconOf.values()])].sort();
const radixSource = read("node_modules/@radix-ui/react-icons/dist/react-icons.esm.js");
const lucideIndex = read("node_modules/lucide-react/dist/esm/lucide-react.mjs");
function lucide(name: string): string {
  const entry = [...lucideIndex.matchAll(/export \{([^}]*)\} from '\.\/(icons\/[^']+)'/g)].find((m) => new RegExp(`default as ${name}\\b`).test(m[1]));
  if (!entry) throw new Error(`no icon ${name}`);
  const source = read(`node_modules/lucide-react/dist/esm/${entry[2]}`);
  const data = source.match(/const __iconData = (\{[\s\S]*?\n\});/);
  if (!data) throw new Error(`no shapes in ${entry[2]}`);
  return (new Function(`return ${data[1]}`)().node as [string, Record<string, string>][])
    .map(([tag, a]) => asPath(tag, a))
    .join("");
}
// One path draws the same as the separate shapes.
function asPath(tag: string, a: Record<string, string>): string {
  const n = (k: string) => Number(a[k] ?? 0);
  const arc = (rx: number, ry: number, x: number, y: number) => `a${rx} ${ry} 0 0 1 ${x} ${y}`;
  switch (tag) {
    case "path": return a.d.replace(/^m\s*(-?[\d.]+)[ ,]*(-?[\d.]+)\s*(?=[-\d.])/, "M$1 $2l").replace(/^m/, "M");
    case "circle": return `M${n("cx") - n("r")} ${n("cy")}${arc(n("r"), n("r"), 2 * n("r"), 0)}${arc(n("r"), n("r"), -2 * n("r"), 0)}z`;
    case "ellipse": return `M${n("cx") - n("rx")} ${n("cy")}${arc(n("rx"), n("ry"), 2 * n("rx"), 0)}${arc(n("rx"), n("ry"), -2 * n("rx"), 0)}z`;
    case "line": return `M${n("x1")} ${n("y1")}L${n("x2")} ${n("y2")}`;
    case "polyline": return `M${a.points}`;
    case "polygon": return `M${a.points}z`;
    case "rect": {
      const r = Number(a.rx ?? a.ry ?? 0), w = n("width") - 2 * r, h = n("height") - 2 * r;
      const corner = (x: number, y: number) => (r ? arc(r, r, x, y) : "");
      return `M${n("x") + r} ${n("y")}h${w}${corner(r, r)}v${h}${corner(-r, r)}h${-w}${corner(-r, -r)}v${-h}${corner(r, -r)}z`;
    }
    default: throw new Error(`cannot draw ${tag}`);
  }
}
function radix(name: string): string {
  const at = radixSource.indexOf(`var ${name} = `);
  const body = radixSource.slice(at, radixSource.indexOf("});\n", radixSource.indexOf("createElement(\"path\"", at)));
  const attrs = body.slice(body.indexOf('createElement("path"'));
  const pick = (a: string) => attrs.match(new RegExp(`${a}: "([^"]+)"`))?.[1];
  return pick("d")!;
}
write(
  "Icon",
  `${made("Icon")}
pub type Icon =
${[...names, ...RADIX].map((n) => `  | ${n}`).join("\n")}

fn outline(_ of: Icon) -> Text
= match of {
${names.map((n) => `  Icon.${n} => ${text(lucide(n))},`).join("\n")}
${RADIX.map((n) => `  Icon.${n} => ${text(radix(n))},`).join("\n")}
}

fn is_solid(_ of: Icon) -> Bool
= of == ${RADIX.map((n) => `Icon.${n}`).join(" || of == ")}

-- \`look\` holds the classes, such as the size.
pub view icon(of: Icon, look: ClassList) -> View(Never) content { Phrasing, Embedded } = {
  if is_solid(of) {
    svg(class: look, width: "15", height: "15", view_box: "0 0 15 15", fill: "none", aria_hidden: "true") {
      path(d: outline(of), fill: "currentColor", fill_rule: "evenodd", clip_rule: "evenodd")
    }
  } else {
    svg(class: look, width: "24", height: "24", view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "2", stroke_linecap: "round", stroke_linejoin: "round", aria_hidden: "true") {
      path(d: outline(of))
    }
  }
}
`,
);

// --- Currencies --------------------------------------------------------------------------------------------------

const currencies = Object.values(currencyData["en-US"]);
write(
  "CurrencyList",
  `${made("CurrencyList")}
import Spliit.Money

pub let all: Array(Spliit.Money.Currency) = [
${currencies.map((c) => `  Spliit.Money.Currency { code: ${text(c.code)}, name: ${text(c.name)}, symbol: ${text(c.symbol)}, digits: ${c.decimal_digits} },`).join("\n")}
]
`,
);

/**
 * 极简参数解析：只够 Agent CLI 用（`--flag value`、`--flag=value`、布尔 flag、短别名）。
 * 不引第三方依赖；未知参数 / 缺值都收集进 `errors`，交给调用方统一报错。
 */
export interface ArgSpec {
  /** 需要取值的参数名（不带 `--`） */
  value?: readonly string[];
  /** 布尔开关名（不带 `--`） */
  boolean?: readonly string[];
  /** 短别名 → 长名，例如 `{ j: "json", h: "help", n: "frames" }` */
  aliases?: Readonly<Record<string, string>>;
}

export interface ParsedArgv {
  positionals: string[];
  values: Record<string, string>;
  flags: Record<string, boolean>;
  errors: string[];
}

export const parseArgv = (argv: readonly string[], spec: ArgSpec = {}): ParsedArgv => {
  const valueNames = new Set(spec.value ?? []);
  const boolNames = new Set(spec.boolean ?? []);
  const aliases = spec.aliases ?? {};
  const result: ParsedArgv = { positionals: [], values: {}, flags: {}, errors: [] };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--") {
      result.positionals.push(...argv.slice(index + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const rawName = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const name = aliases[rawName] ?? rawName;
      if (valueNames.has(name)) {
        if (eq !== -1) {
          result.values[name] = arg.slice(eq + 1);
        } else {
          const next = argv[index + 1];
          if (next === undefined || next.startsWith("--")) {
            result.errors.push(`--${name} 需要一个值`);
          } else {
            result.values[name] = next;
            index += 1;
          }
        }
      } else if (boolNames.has(name)) {
        if (eq !== -1) result.errors.push(`--${name} 不接受值`);
        else result.flags[name] = true;
      } else {
        result.errors.push(`不认识的参数：${arg}`);
      }
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      const name = aliases[arg.slice(1)] ?? arg.slice(1);
      if (boolNames.has(name)) {
        result.flags[name] = true;
      } else if (valueNames.has(name)) {
        const next = argv[index + 1];
        if (next === undefined || next.startsWith("--")) {
          result.errors.push(`-${arg.slice(1)} 需要一个值`);
        } else {
          result.values[name] = next;
          index += 1;
        }
      } else {
        result.errors.push(`不认识的参数：${arg}`);
      }
      continue;
    }
    result.positionals.push(arg);
  }
  return result;
};

/** 解析正整数参数；不是正整数返回 undefined。 */
export const parsePositiveInt = (value: string | undefined): number | undefined => {
  if (value === undefined || !/^\d+$/.test(value.trim())) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
};

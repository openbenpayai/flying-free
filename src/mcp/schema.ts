type Schema = Record<string, unknown>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const labelOf = (path: string): string => (path === "$" ? "arguments" : path.replace(/^\$\./, ""));

const typeMatches = (value: unknown, type: string): boolean => {
  switch (type) {
    case "object":
      return isRecord(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      return true;
  }
};

const validateValue = (value: unknown, schema: Schema, path: string): string | null => {
  const type = typeof schema.type === "string" ? schema.type : undefined;
  if (type !== undefined && !typeMatches(value, type)) {
    return `参数 ${labelOf(path)} 类型不正确，应为 ${type}`;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    const allowed = schema.enum.map((item) => JSON.stringify(item)).join(" / ");
    return path.endsWith(".canvas")
      ? `不支持的画幅：只能是 ${allowed}`
      : `参数 ${labelOf(path)} 只能是 ${allowed}`;
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      return `参数 ${labelOf(path)} 不能小于 ${schema.minimum}`;
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      return `参数 ${labelOf(path)} 不能大于 ${schema.maximum}`;
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      return `参数 ${labelOf(path)} 至少需要 ${schema.minItems} 项`;
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      return `参数 ${labelOf(path)} 最多允许 ${schema.maxItems} 项`;
    }
    if (isRecord(schema.items)) {
      for (let index = 0; index < value.length; index += 1) {
        const issue = validateValue(value[index], schema.items, `${path}[${index}]`);
        if (issue) return issue;
      }
    }
  }
  if (isRecord(value)) {
    const required = Array.isArray(schema.required)
      ? schema.required.filter((item): item is string => typeof item === "string")
      : [];
    for (const key of required) {
      if (value[key] === undefined || value[key] === null) {
        return `缺少必填参数 ${labelOf(`${path}.${key}`)}`;
      }
    }
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const [key, child] of Object.entries(value)) {
      const childSchema = isRecord(properties[key]) ? properties[key] : undefined;
      if (childSchema) {
        if (child === undefined || child === null) continue;
        const issue = validateValue(child, childSchema, `${path}.${key}`);
        if (issue) return issue;
        continue;
      }
      if (schema.additionalProperties === false) {
        return `不支持的参数 ${labelOf(`${path}.${key}`)}`;
      }
      if (isRecord(schema.additionalProperties) && child !== undefined) {
        const issue = validateValue(child, schema.additionalProperties, `${path}.${key}`);
        if (issue) return issue;
      }
    }
  }
  return null;
};

export const validateArguments = (value: unknown, schema: Schema): string | null =>
  validateValue(value, schema, "$");

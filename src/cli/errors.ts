/** CLI 错误：带稳定的 `code` 与可选 `hint`，`--json` 模式下原样进 JSON。 */
export class CliError extends Error {
  readonly code: string | undefined;
  readonly hint: string | undefined;

  constructor(message: string, options: { code?: string; hint?: string } = {}) {
    super(message);
    this.name = "CliError";
    this.code = options.code;
    this.hint = options.hint;
  }
}

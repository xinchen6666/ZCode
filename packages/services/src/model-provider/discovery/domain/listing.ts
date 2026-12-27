import type { DiscoveryResult, DiscoveredModel } from "../contract.js";

type Row = Readonly<Record<string, unknown>>;
function record(value: unknown): Row | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : undefined;
}

export function officialMessagesRoot(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const url = value.trim();
  return (
    url === "https://api.deepseek.com/anthropic" || url === "https://api.deepseek.com/anthropic/"
  );
}

function capacity(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= 16_777_216
    ? value
    : undefined;
}

function modalities(value: unknown): string[] | undefined {
  // 空数组或未知模态不代表明确拒绝文本，更不能据此写入图片能力覆盖。
  return Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => item === "text" || item === "image")
    ? value
    : undefined;
}

function decode(row: Row, id: string, key: string): DiscoveredModel {
  const name = typeof row.name === "string" ? row.name.trim() : "";
  const inputs = modalities(row.input_modalities);
  const outputs = modalities(row.output_modalities);
  const capabilities = record(row.api_capabilities);
  const messages = record(capabilities?.anthropic_messages);
  const system = messages?.system_prompt_update;
  const tools = messages?.tool_update;
  const effort = record(row.effort);
  const levels = Array.isArray(effort?.supported_levels)
    ? [
        ...new Set(
          effort.supported_levels.filter(
            (level): level is string =>
              typeof level === "string" &&
              /^[a-z0-9_-]{1,24}$/i.test(level) &&
              !level.includes(key),
          ),
        ),
      ].slice(0, 12)
    : [];
  const preferred = effort?.default_level;
  const context = capacity(row.context_window);
  const output = capacity(row.max_output_tokens);
  const declaredMessages =
    (system === "in-history" || system === "leading-only") &&
    (tools === "addition-only" || tools === "leading-only");
  const incompatible =
    (inputs && !inputs.includes("text")) ||
    (outputs && !outputs.includes("text")) ||
    capabilities?.anthropic_messages === false ||
    messages?.supported === false;
  return {
    id,
    ...(name &&
    name.length <= 120 &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) &&
    !name.includes(key)
      ? { name }
      : {}),
    compatibility: incompatible ? "unsupported" : declaredMessages ? "supported" : "unknown",
    ...(context ? { contextWindow: context } : {}),
    ...(output && context && output < context ? { maxOutputTokens: output } : {}),
    ...(inputs ? { textInput: inputs.includes("text"), imageInput: inputs.includes("image") } : {}),
    ...(outputs ? { textOutput: outputs.includes("text") } : {}),
    ...(levels.length ? { effort: levels } : {}),
    ...(typeof preferred === "string" && levels.includes(preferred)
      ? { defaultEffort: preferred }
      : {}),
    ...(system === "in-history" || system === "leading-only" ? { systemPromptUpdate: system } : {}),
    ...(tools === "addition-only" || tools === "leading-only" ? { toolUpdate: tools } : {}),
  };
}

export function parseListing(body: unknown, key: string): DiscoveryResult {
  const envelope = record(body);
  const data = envelope?.data;
  if (
    !Array.isArray(data) ||
    data.length > 512 ||
    (envelope?.object !== undefined && envelope.object !== "list")
  ) {
    return { ok: false, code: "invalid" };
  }
  const seen = new Set<string>();
  const entries: DiscoveredModel[] = [];
  for (const value of data) {
    const row = record(value);
    const id = row?.id;
    if (!row || typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) continue;
    if (id.includes(key) || seen.has(id) || Object.hasOwn(Object.prototype, id)) continue;
    seen.add(id);
    entries.push(decode(row, id, key));
  }
  // 空目录是有效结果；全是坏行不能冲掉上次成功的同作用域目录。
  return data.length && !entries.length ? { ok: false, code: "invalid" } : { ok: true, entries };
}

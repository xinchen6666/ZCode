import type { DiscoveryResult, DiscoveredModel } from "../contract.js";

type Row = Readonly<Record<string, unknown>>;
function record(value: unknown): Row | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : undefined;
}

function validId(value: unknown, key: string): value is string {
  // ID 原样进入 Registry。允许聚合网关的命名空间，但不接收空段、路径跳转、变体分隔符或原型属性。
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    !value.includes(key) &&
    value
      .split("/")
      .every(
        (part) =>
          /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(part) &&
          part !== "prototype" &&
          !Object.hasOwn(Object.prototype, part),
      )
  );
}

function displayName(value: unknown, key: string): string | undefined {
  if (typeof value !== "string" || value.length > 120 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value))
    return;
  if (value.includes(key) || value.includes(encodeURIComponent(key))) return;
  return value.trim() || undefined;
}

function capability(value: unknown): boolean | undefined {
  const supported = typeof value === "boolean" ? value : record(value)?.supported;
  return typeof supported === "boolean" ? supported : undefined;
}

function protocolSupport(capabilities: Row | undefined, apiFormat: string): boolean | undefined {
  // 目录可能同时列出多套协议。仅看当前协议，冲突或混合的别名以明确否定为准。
  const flags =
    apiFormat === "openai-responses"
      ? [capabilities?.openai_responses, capabilities?.responses]
      : apiFormat === "openai-chat-completions"
        ? [capabilities?.openai_chat_completions, capabilities?.chat_completions]
        : apiFormat === "anthropic-messages"
          ? [capabilities?.anthropic_messages]
          : [];
  const supported = flags.map(capability);
  if (supported.includes(false)) return false;
  return supported.includes(true) ? true : undefined;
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

function decode(row: Row, id: string, key: string, apiFormat: string): DiscoveredModel {
  const name = displayName(row.name, key) ?? displayName(row.display_name, key);
  const inputs = modalities(row.input_modalities);
  const outputs = modalities(row.output_modalities);
  const capabilities = record(row.api_capabilities);
  const supported = protocolSupport(capabilities, apiFormat);
  const messages =
    apiFormat === "anthropic-messages" ? record(capabilities?.anthropic_messages) : undefined;
  const system = messages?.system_prompt_update;
  const tools = messages?.tool_update;
  const effort = record(row.effort) ?? record(row.reasoning);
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
    supported === false;
  return {
    id,
    ...(name ? { name } : {}),
    compatibility: incompatible
      ? "unsupported"
      : supported || declaredMessages
        ? "supported"
        : "unknown",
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

export function parseListing(body: unknown, key: string, apiFormat: string): DiscoveryResult {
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
    if (!row || !validId(id, key) || seen.has(id)) continue;
    seen.add(id);
    entries.push(decode(row, id, key, apiFormat));
  }
  // 空目录是有效结果；全是坏行不能冲掉上次成功的同作用域目录。
  return data.length && !entries.length ? { ok: false, code: "invalid" } : { ok: true, entries };
}

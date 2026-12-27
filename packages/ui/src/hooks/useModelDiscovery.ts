import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useServices } from "./useServices.js";
import type {
  Candidate,
  DiscoveryIssue,
  DiscoveryProps,
  DiscoveryResult,
} from "@/settings/model-provider-section/discovery/contract.js";
import type { ModelConfigObject } from "@zcode/provider";

function candidateConfig(model: Candidate): ModelConfigObject {
  // 只有协议能力完整的记录才可覆盖推荐值。绝不把目录中的原始映射作为执行表达式。
  if (model.compatibility !== "supported") return {};
  const properties = {
    ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
    ...(model.imageInput === undefined ? {} : { inputFormat: { supportsImage: model.imageInput } }),
    ...(model.systemPromptUpdate
      ? { supportsMidConversationSystem: model.systemPromptUpdate === "in-history" }
      : {}),
  };
  return {
    ...(Object.keys(properties).length ? { properties } : {}),
    ...(model.maxOutputTokens
      ? { optionSpecs: { maxOutputTokens: { max: model.maxOutputTokens } } }
      : {}),
  };
}

interface Session {
  readonly scope: object;
  readonly entries?: readonly Candidate[];
  readonly issue?: DiscoveryIssue;
  readonly busy?: "loading" | "saving";
  readonly selected: readonly string[];
  readonly added: readonly string[];
}

/** 显式命名返回类型，避免声明生成引用 services 内部发现合同路径（TS2883）。 */
export interface ModelDiscoveryView {
  readonly current: Session | null;
  readonly stale: boolean;
  readonly existing: Set<string>;
  readonly eligible: readonly Candidate[];
  readonly selected: Set<string>;
  readonly pending: readonly Candidate[];
  readonly refresh: () => Promise<void>;
  readonly close: () => void;
  readonly select: (ids: readonly string[]) => void;
  readonly add: () => Promise<void>;
}

function requestId() {
  // getRandomValues 在非安全上下文的局域网 Web 也可用，不依赖 randomUUID。
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

export function useModelDiscovery({
  draft,
  blocked,
  existingIds,
  onAdd,
}: DiscoveryProps): ModelDiscoveryView {
  const { providerSettingsService: service } = useServices();
  const { providerId, baseUrl, apiFormat, apiKey } = draft;
  const scope = useMemo(
    () => ({ service, providerId, baseUrl, apiFormat, apiKey, blocked }),
    [service, providerId, baseUrl, apiFormat, apiKey, blocked],
  );
  const [session, setSession] = useState<Session | null>(null);
  // 同名供应商也可能属于不同 Environment。新作用域渲染第一帧就不能展示旧候选。
  const current = session?.scope === scope ? session : null;
  const active = useRef<{ id?: string } | null>(null);
  useLayoutEffect(() => {
    setSession(null);
    return () => {
      const id = active.current?.id;
      active.current = null;
      if (id) void scope.service.cancelModelDiscovery?.(id).catch(() => undefined);
    };
  }, [scope]);

  function close() {
    if (active.current && !active.current.id) return;
    const id = active.current?.id;
    active.current = null;
    setSession(null);
    if (id) void service.cancelModelDiscovery?.(id).catch(() => undefined);
  }

  async function refresh() {
    if (active.current || blocked) return;
    const attempt = { id: requestId() };
    active.current = attempt;
    const previous = current ?? { scope, selected: [], added: [] };
    setSession({ ...previous, issue: undefined, busy: "loading" });
    let result: DiscoveryResult;
    try {
      result = service.discoverModels
        ? await service.discoverModels({ ...draft, requestId: attempt.id })
        : { ok: false, code: "unavailable" };
    } catch {
      // 老版本远程 Host 可能不认识这个方法；不把 RPC 原始异常传给用户或日志。
      result = { ok: false, code: "unavailable" };
    }
    if (active.current !== attempt) return;
    active.current = null;
    if (result.ok === false) {
      setSession({ ...previous, busy: undefined, issue: result.code });
      return;
    }
    // 刷新后能力和容量可能变化，重新确认而不是沿用旧选择。
    setSession({ scope, entries: result.entries, added: previous.added, selected: [] });
  }

  const existing = new Set([...existingIds, ...(current?.added ?? [])]);
  const eligible = (current?.entries ?? []).filter(
    (item) => item.compatibility !== "unsupported" && !existing.has(item.id),
  );
  const selected = new Set(current?.selected);
  const pending = eligible.filter((item) => selected.has(item.id));
  const stale = Boolean(current?.entries && current.issue && current.issue !== "save");
  function select(ids: readonly string[]) {
    if (!current || stale || active.current) return;
    setSession({ ...current, selected: ids, issue: undefined });
  }
  async function add() {
    if (active.current || !current || !pending.length || stale) return;
    const attempt = {};
    active.current = attempt;
    const added = [...current.added];
    setSession({ ...current, busy: "saving", issue: undefined });
    try {
      for (const model of pending) {
        if (active.current !== attempt) return;
        await onAdd(model.id, candidateConfig(model));
        added.push(model.id);
      }
      if (active.current === attempt) setSession(null);
    } catch {
      if (active.current === attempt) {
        setSession({
          ...current,
          added,
          selected: current.selected.filter((id) => !added.includes(id)),
          issue: "save",
          busy: undefined,
        });
      }
    } finally {
      if (active.current === attempt) active.current = null;
    }
  }
  return { current, stale, existing, eligible, selected, pending, refresh, close, select, add };
}

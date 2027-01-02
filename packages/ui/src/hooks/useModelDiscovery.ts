import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useServices } from "./useServices.js";
import type {
  Candidate,
  DiscoveryIssue,
  DiscoveryProps,
  DiscoveryResult,
} from "@/settings/model-provider-section/discovery/contract.js";
import type { ModelConfigObject } from "@zcode/provider";

function candidateConfig(model: Candidate, apiFormat: string): ModelConfigObject {
  // 协议未知不等于字段无效。只投影 Host 已验证、能精确表示的事实；ID-only 沿用推荐配置。
  const inputFormat = {
    ...(model.textInput === undefined ? {} : { supportsText: model.textInput }),
    ...(model.imageInput === undefined ? {} : { supportsImage: model.imageInput }),
  };
  const properties = {
    ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
    ...(Object.keys(inputFormat).length ? { inputFormat } : {}),
    ...(model.textOutput === undefined ? {} : { outputFormat: { supportsText: model.textOutput } }),
    ...(apiFormat === "anthropic-messages" && model.systemPromptUpdate
      ? { supportsMidConversationSystem: model.systemPromptUpdate === "in-history" }
      : {}),
  };
  return {
    ...(Object.keys(properties).length ? { properties } : {}),
    ...(model.maxOutputTokens && model.contextWindow && model.maxOutputTokens < model.contextWindow
      ? { optionSpecs: { maxOutputTokens: { max: model.maxOutputTokens } } }
      : {}),
  };
}

interface Session {
  readonly scope: object;
  readonly entries?: readonly Candidate[];
  readonly issue?: DiscoveryIssue;
  readonly busy?: "loading" | "saving";
  readonly search: string;
  readonly failed: readonly string[];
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
  readonly setSearch: (value: string) => void;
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
  templateId,
  blocked,
  existingIds,
  onAdd,
}: DiscoveryProps): ModelDiscoveryView {
  const { providerSettingsService: service } = useServices();
  const { providerId, baseUrl, apiFormat, apiKey, keyScope } = draft;
  const scope = useMemo(
    () => ({ service, providerId, templateId, baseUrl, apiFormat, apiKey, keyScope, blocked }),
    [service, providerId, templateId, baseUrl, apiFormat, apiKey, keyScope, blocked],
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
    const previous = current ?? { scope, search: "", failed: [], selected: [], added: [] };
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
    setSession({
      scope,
      entries: result.entries,
      added: previous.added,
      search: "",
      failed: [],
      selected: [],
    });
  }

  const existing = new Set([...existingIds, ...(current?.added ?? [])]);
  const eligible = (current?.entries ?? []).filter(
    (item) => item.compatibility !== "unsupported" && !existing.has(item.id),
  );
  const selected = new Set(current?.selected);
  const pending = eligible.filter((item) => selected.has(item.id));
  const stale = Boolean(current?.entries && current.issue && current.issue !== "save");
  function setSearch(search: string) {
    if (!current || active.current) return;
    setSession({ ...current, search });
  }
  function select(ids: readonly string[]) {
    if (!current || stale || active.current) return;
    setSession({ ...current, selected: ids });
  }
  async function add() {
    if (active.current || !current || !pending.length || stale) return;
    const attempt = {};
    active.current = attempt;
    const added = [...current.added];
    const failed: string[] = [];
    setSession({ ...current, busy: "saving", issue: undefined });
    try {
      for (const model of pending) {
        if (active.current !== attempt) return;
        try {
          await onAdd(model.id, candidateConfig(model, apiFormat));
          added.push(model.id);
        } catch {
          // 一项失败不能中断后续提交，也不能把服务异常（可能包含凭据）带回 UI。
          failed.push(model.id);
        }
      }
      if (active.current !== attempt) return;
      // 失败项可能在当前筛选范围之外。恢复完整列表，并保留仅失败项的选择供重试。
      setSession(
        failed.length
          ? {
              ...current,
              search: "",
              failed,
              added,
              selected: failed,
              issue: "save",
              busy: undefined,
            }
          : null,
      );
    } finally {
      if (active.current === attempt) active.current = null;
    }
  }
  return {
    current,
    stale,
    existing,
    eligible,
    selected,
    pending,
    refresh,
    close,
    setSearch,
    select,
    add,
  };
}

import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor, IProviderSettingsService } from "@zcode/services";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { ModelDiscovery } from "@/settings/model-provider-section/discovery/index.js";
import "@/styles.css";

const params = new URLSearchParams(location.search);
const requestedLocale = params.get("locale");
const locale =
  requestedLocale === "zh-CN" || requestedLocale === "ja-JP" ? requestedLocale : "en-US";
document.documentElement.className =
  locale === "zh-CN" ? "light theme-zai-light" : "dark theme-zai-dark";
// 模拟 Host 的订阅取消：cancelModelDiscovery 必须真正中止在途请求，
// 而不是只通知一个旁路端点。
const pending = new Map<string, AbortController>();
const service: Pick<IProviderSettingsService, "discoverModels" | "cancelModelDiscovery"> = {
  async discoverModels(input) {
    if (input.providerId !== "instance" || input.apiKey !== "synthetic-current")
      throw new Error("wrong scope");
    const controller = new AbortController();
    pending.set(input.requestId, controller);
    try {
      const response = await fetch("/fake/list", {
        signal: controller.signal,
        headers: { "x-request-id": input.requestId },
      });
      const result = await response.json();
      if (params.has("late"))
        document.documentElement.dataset.lastReply = result.entries[0]?.id ?? "empty";
      return result;
    } catch {
      if (!controller.signal.aborted) throw new Error("synthetic-list-failed");
      await fetch("/fake/aborted", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId: input.requestId }),
      }).catch(() => undefined);
      return { ok: false, code: "cancelled" };
    } finally {
      pending.delete(input.requestId);
    }
  },
  async cancelModelDiscovery(requestId) {
    // 模拟旧远程服务已接收取消，但成功响应仍在返回途中。
    if (!params.has("late")) pending.get(requestId)?.abort();
    await fetch("/fake/cancel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId }),
    });
  },
};
const services = { providerSettingsService: service } as unknown as IServiceAccessor;

function Fixture() {
  const [key, setKey] = useState("");
  const [saved, setSaved] = useState(["preexisting"]);
  return (
    <ServiceProvider services={services}>
      <ZCodeIntlProvider initialLocale={locale}>
        <input
          type="password"
          aria-label="Synthetic key"
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
        <ModelDiscovery
          draft={{
            providerId: "instance",
            apiFormat: "anthropic-messages",
            baseUrl: "https://api.deepseek.com/anthropic",
            apiKey: key,
          }}
          existingIds={saved}
          onAdd={async (id, config) => {
            const response = await fetch("/fake/save", {
              method: "POST",
              body: JSON.stringify({ id, config }),
            });
            if (!response.ok) throw new Error("synthetic-private-error");
            setSaved((old) => [...old, id]);
          }}
        />
        <output data-testid="saved">{saved.join(",")}</output>
      </ZCodeIntlProvider>
    </ServiceProvider>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);

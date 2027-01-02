import { useId } from "react";
import { ListPlus, RefreshCw } from "lucide-react";
import { resolveDiscoveryTarget } from "@zcode/provider";
import { useZCodeIntl, type IntlInstance } from "@/i18n/IntlProvider.js";
import { useModelDiscovery } from "@/hooks/useModelDiscovery.js";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Input } from "@/components/ui/input.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.js";
import type { Candidate, DiscoveryProps } from "./contract.js";

function formatLabel(apiFormat: string, intl: IntlInstance) {
  switch (apiFormat) {
    case "anthropic-messages":
      return intl.formatMessage({ id: "settings.modelProvider.apiFormat.title.anthropicMessages" });
    case "openai-chat-completions":
      return intl.formatMessage({ id: "settings.modelProvider.apiFormat.title.chatCompletions" });
    case "openai-responses":
      return intl.formatMessage({ id: "settings.modelProvider.apiFormat.title.responses" });
    default:
      return undefined;
  }
}

function describe(model: Candidate, intl: IntlInstance, messages: boolean) {
  const label = (name: string, value: string | number = "") =>
    intl.formatMessage({ id: `settings.discovery.${name}` }, { value });
  return [
    model.compatibility === "unsupported"
      ? label("incompatible")
      : model.compatibility === "unknown"
        ? label("unknown")
        : label("compatible"),
    model.contextWindow && label("context", model.contextWindow),
    model.maxOutputTokens && label("output", model.maxOutputTokens),
    model.textInput && label("textIn"),
    model.imageInput && label("imageIn"),
    model.textOutput && label("textOut"),
    model.effort?.length && label("effort", model.effort.join(" / ")),
    model.defaultEffort && label("defaultLevel", model.defaultEffort),
    messages && model.systemPromptUpdate && label("system", model.systemPromptUpdate),
    messages && model.toolUpdate && label("tools", model.toolUpdate),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function ModelDiscovery(props: DiscoveryProps) {
  const { intl } = useZCodeIntl();
  const hintId = useId();
  const text = (id: string, count = 0) =>
    intl.formatMessage({ id: `settings.discovery.${id}` }, { count });
  const { apiFormat, baseUrl, apiKey } = props.draft;
  const target = resolveDiscoveryTarget(baseUrl, apiFormat, props.templateId);
  const format = formatLabel(apiFormat, intl);
  const hint =
    props.blocked ??
    (!format
      ? "protocol"
      : !target
        ? "address"
        : !/^[\x21-\x7e]{1,4096}$/.test(apiKey.trim())
          ? "key"
          : null);
  const {
    current,
    stale,
    existing,
    selected,
    eligible,
    pending,
    close,
    refresh,
    add,
    setSearch,
    select,
  } = useModelDiscovery(props);
  const loading = current?.busy === "loading";
  const saving = current?.busy === "saving";
  const locked = Boolean(current?.busy) || stale;
  const query = current?.search.trim().toLowerCase() ?? "";
  const matches = (item: Candidate) =>
    !query ||
    item.id.toLowerCase().includes(query) ||
    Boolean(item.name?.toLowerCase().includes(query));
  const visible = current?.entries?.filter(matches) ?? [];
  const selectable = eligible.filter((item) => matches(item) && !selected.has(item.id));
  const failed = new Set(current?.failed);
  const retry = pending.length > 0 && pending.every((item) => failed.has(item.id));
  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1">
      <span
        id={hintId}
        className="min-w-0 max-w-48 text-right text-ui-sm wrap-anywhere text-foreground-subtle"
      >
        {hint ? text(hint) : <bdi dir="ltr">{target?.host}</bdi>}
      </span>
      <Dialog open={current !== null} onOpenChange={(open) => (open ? void refresh() : close())}>
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="secondary"
            className="rounded-lg"
            disabled={Boolean(hint)}
            aria-describedby={hintId}
            data-testid="provider-discover-models"
          >
            <ListPlus data-icon="inline-start" aria-hidden="true" />
            {text("fetch")}
          </Button>
        </DialogTrigger>
        {current && (
          <DialogContent
            className="flex max-h-[85dvh] flex-col gap-3 overflow-auto sm:max-w-lg"
            showCloseButton={!saving}
            data-testid="provider-discovery-dialog"
          >
            <DialogHeader className="min-w-0 pr-7 wrap-anywhere">
              <DialogTitle>{text("title")}</DialogTitle>
              <DialogDescription>
                <span className="block text-foreground">
                  <bdi>{props.providerName}</bdi> · <bdi dir="ltr">{target?.host}</bdi> · {format}
                </span>
                {text("description")}
              </DialogDescription>
            </DialogHeader>
            <div className="flex items-center gap-2">
              <Input
                type="search"
                autoComplete="off"
                className="rounded-lg compact-web:text-mobile-input-safe"
                aria-label={text("search")}
                placeholder={text("search")}
                data-testid="discovery-search"
                disabled={Boolean(current.busy) || !current.entries?.length}
                value={current.search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                className="rounded-lg"
                disabled={Boolean(current.busy)}
                data-testid="discovery-refresh"
                onClick={() => void refresh()}
              >
                <RefreshCw aria-hidden="true" data-icon="inline-start" />
                {intl.formatMessage({ id: "common.refresh" })}
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                className="rounded-lg"
                disabled={locked || !selectable.length}
                data-testid="discovery-select-all"
                onClick={() => select([...selected, ...selectable.map((item) => item.id)])}
              >
                {text("selectAll")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="rounded-lg"
                disabled={locked || !pending.length}
                data-testid="discovery-clear"
                onClick={() => select([])}
              >
                {text("clear")}
              </Button>
              {current.entries && (
                <span className="ml-auto text-ui-sm text-foreground-subtle" aria-live="polite">
                  {text("total", current.entries.length)} · {text("selected", pending.length)}
                </span>
              )}
            </div>
            {current.busy && (
              <p role="status" className="text-foreground-subtle">
                {text(current.busy)}
              </p>
            )}
            {current.issue && (
              <p role="alert" className="text-destructive">
                {text(current.issue, failed.size)} {stale && text("stale")}
              </p>
            )}
            {!current.issue && !loading && current.entries?.length === 0 && (
              <p role="status">{text("empty")}</p>
            )}
            {Boolean(current.entries?.length) && !loading && !visible.length && (
              <p role="status" className="text-foreground-subtle">
                {text("noMatches")}
              </p>
            )}
            {visible.length > 0 && (
              <ul className="min-h-16 min-w-0 space-y-0.5 overflow-y-auto rounded-xl border border-input-border p-1">
                {visible.map((item) => {
                  const added = existing.has(item.id);
                  const disabled = locked || added || item.compatibility === "unsupported";
                  return (
                    <li key={item.id} data-discovered-model={item.id}>
                      <label className="flex min-w-0 items-start gap-2 rounded-lg p-2 hover:bg-surface-hover">
                        <Checkbox
                          className="mt-0.5"
                          aria-label={item.id}
                          disabled={disabled}
                          checked={added || selected.has(item.id)}
                          onCheckedChange={(value) => {
                            const next = new Set(selected);
                            if (value === true) next.add(item.id);
                            else next.delete(item.id);
                            select([...next]);
                          }}
                        />
                        <span className="min-w-0 flex-1 wrap-anywhere">
                          {item.name && item.name !== item.id && (
                            <span className="block font-medium">{item.name}</span>
                          )}
                          <span className="block font-mono break-all">{item.id}</span>
                          <span className="block text-ui-sm text-foreground-subtle">
                            {describe(item, intl, apiFormat === "anthropic-messages")}
                          </span>
                        </span>
                        {added ? (
                          <span className="text-ui-sm text-foreground-subtle">{text("added")}</span>
                        ) : failed.has(item.id) ? (
                          <span className="text-ui-sm text-destructive">{text("failed")}</span>
                        ) : null}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                className="rounded-lg"
                disabled={saving}
                onClick={close}
                data-testid="discovery-cancel"
              >
                {intl.formatMessage({ id: "common.cancel" })}
              </Button>
              <Button
                type="button"
                className="rounded-lg"
                disabled={locked || !pending.length}
                onClick={() => void add()}
                data-testid="discovery-add"
              >
                {text(retry ? "retry" : "add", pending.length)}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

import { useId } from "react";
import { ListPlus, RefreshCw } from "lucide-react";
import { useZCodeIntl, type IntlInstance } from "@/i18n/IntlProvider.js";
import { useModelDiscovery } from "@/hooks/useModelDiscovery.js";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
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

function describe(model: Candidate, intl: IntlInstance) {
  const label = (name: string, value: string | number = "") =>
    intl.formatMessage({ id: `settings.discovery.${name}` }, { value });
  return [
    model.compatibility === "unsupported"
      ? label("incompatible")
      : model.compatibility === "unknown"
        ? label("unknown")
        : "Messages",
    model.contextWindow && label("context", model.contextWindow),
    model.maxOutputTokens && label("output", model.maxOutputTokens),
    model.textInput && label("textIn"),
    model.imageInput && label("imageIn"),
    model.textOutput && label("textOut"),
    model.effort?.length && label("effort", model.effort.join(" / ")),
    model.defaultEffort && label("defaultLevel", model.defaultEffort),
    model.systemPromptUpdate && label("system", model.systemPromptUpdate),
    model.toolUpdate && label("tools", model.toolUpdate),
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
  const supported =
    apiFormat === "anthropic-messages" &&
    /^https:\/\/api\.deepseek\.com\/anthropic\/?$/.test(baseUrl.trim());
  const hint =
    props.blocked ??
    (!supported ? "unsupported" : !/^[\x21-\x7e]{1,4096}$/.test(apiKey.trim()) ? "key" : null);
  const { current, stale, existing, selected, eligible, pending, close, refresh, add, select } =
    useModelDiscovery(props);
  const loading = current?.busy === "loading";
  const saving = current?.busy === "saving";
  const locked = Boolean(current?.busy) || stale;
  const all = eligible.length > 0 && pending.length === eligible.length;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Dialog open={current !== null} onOpenChange={(open) => (open ? void refresh() : close())}>
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="secondary"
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
            <DialogHeader className="pr-7">
              <DialogTitle>{text("title")}</DialogTitle>
              <DialogDescription>{text("description")}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={locked || eligible.length === 0}
                data-testid="discovery-select-all"
                onClick={() => select(all ? [] : eligible.map((item) => item.id))}
              >
                {text(all ? "clear" : "selectAll")}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(current.busy)}
                data-testid="discovery-refresh"
                onClick={() => void refresh()}
              >
                <RefreshCw aria-hidden="true" data-icon="inline-start" />
                {intl.formatMessage({ id: "common.refresh" })}
              </Button>
            </div>
            {current.busy && (
              <p role="status" className="text-foreground-subtle">
                {text(current.busy)}
              </p>
            )}
            {current.issue && (
              <p role="alert" className="text-destructive">
                {text(current.issue)} {stale && text("stale")}
              </p>
            )}
            {!current.issue && !loading && current.entries?.length === 0 && (
              <p role="status">{text("empty")}</p>
            )}
            {Boolean(current.entries?.length) && (
              <ul className="min-h-16 min-w-0 space-y-0.5 overflow-y-auto rounded-xl border border-input-border p-1">
                {current.entries?.map((item) => {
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
                        <span className="min-w-0 flex-1 break-words">
                          {item.name && item.name !== item.id && (
                            <span className="block font-medium">{item.name}</span>
                          )}
                          <span className="block font-mono break-all">{item.id}</span>
                          <span className="block text-ui-sm text-foreground-subtle">
                            {describe(item, intl)}
                          </span>
                        </span>
                        {added && (
                          <span className="text-ui-sm text-foreground-subtle">{text("added")}</span>
                        )}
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
                disabled={saving}
                onClick={close}
                data-testid="discovery-cancel"
              >
                {intl.formatMessage({ id: "common.cancel" })}
              </Button>
              <Button
                type="button"
                disabled={locked || !pending.length}
                onClick={() => void add()}
                data-testid="discovery-add"
              >
                {text("add", pending.length)}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
      <span id={hintId} className="min-w-0 flex-1 basis-48 text-ui-sm text-foreground-subtle">
        {text(hint ?? "destination")}
      </span>
    </div>
  );
}

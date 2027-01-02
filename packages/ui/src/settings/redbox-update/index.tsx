import { useRef } from "react";
import {
  ZCODE_PRODUCT_FLAVOR,
  ZCODE_PRODUCT_VERSION,
  type IPlatformService,
  type RedboxDownloadState,
  type RedboxUpdatePort,
} from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import { Progress } from "@/components/ui/progress.js";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";
import type { AvailableUpdate, RedboxUpdateSettingProps } from "./contract.js";
import { canDownload, useRedboxUpdate } from "./useRedboxUpdate.js";

export function hasRedboxUpdateSetting(
  isWindowsDesktop: boolean,
  platform: IPlatformService,
): boolean {
  return isWindowsDesktop && ZCODE_PRODUCT_FLAVOR === "redbox" && Boolean(platform.redboxUpdate);
}

export function RedboxUpdateSetting({ isWindowsDesktop }: RedboxUpdateSettingProps) {
  const platform = usePlatform();
  if (!hasRedboxUpdateSetting(isWindowsDesktop, platform) || !platform.redboxUpdate) return null;
  return <UpdateRow platform={platform} port={platform.redboxUpdate} />;
}

function useUpdateText() {
  const { intl, locale } = useZCodeIntl();
  const text = (name: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `settings.redboxUpdate.${name}` }, values);
  // 不把未知的 IPC 错误码拼成可见翻译键，异常文本和本地路径不能进入反馈。
  const failureText = (prefix: "error" | "failure", code: string) => {
    const label = text(`${prefix}.${code}`);
    return label === `settings.redboxUpdate.${prefix}.${code}`
      ? text(`${prefix}.unavailable`)
      : label;
  };
  const bytes = (amount: number) => {
    const count = Number.isFinite(amount) ? Math.max(amount, 0) : 0;
    const index = count >= 1024 ** 2 ? 2 : count >= 1024 ? 1 : 0;
    const value = (count / 1024 ** index).toLocaleString(locale, { maximumFractionDigits: 1 });
    return `${value} ${["B", "KiB", "MiB"][index]}`;
  };
  const date = (value: number | string | null | undefined) => {
    const timestamp = value == null ? null : new Date(value);
    return timestamp && Number.isFinite(timestamp.getTime()) ? (
      <time dateTime={timestamp.toISOString()}>
        {timestamp.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
      </time>
    ) : null;
  };
  return { text, bytes, date, intl, failureText };
}

function TransferStatus({
  state,
  size,
  cancelling,
}: {
  state: RedboxDownloadState;
  size: number;
  cancelling?: boolean;
}) {
  const { text, bytes, failureText } = useUpdateText();
  if (state.kind === "failed") {
    return (
      <p role="alert" className="text-ui-sm text-destructive">
        {failureText("failure", state.code)}
      </p>
    );
  }
  if (state.kind !== "downloading") {
    return (
      <p role="status" className="text-ui-sm text-foreground">
        {text(`transfer.${state.kind}`)}
      </p>
    );
  }
  const received = Math.min(size, Math.max(state.received, 0));
  const percent = size > 0 ? Math.floor((100 * received) / size) : 0;
  const label = text(
    cancelling
      ? "transfer.cancelling"
      : received === size
        ? "transfer.verifying"
        : "transfer.downloading",
  );
  return (
    <div className="min-w-0 space-y-1.5 text-ui-sm tabular-nums">
      <div className="flex flex-wrap justify-between gap-x-2 text-foreground">
        <span role="status">{label}</span>
        <span>{percent}%</span>
      </div>
      <Progress value={percent} aria-label={label} aria-valuenow={percent} />
      <div className="flex flex-wrap justify-between gap-x-2 text-foreground-subtle">
        <span>
          {bytes(received)} / {bytes(size)}
        </span>
        <span>{bytes(state.bytesPerSecond)}/s</span>
        <span>{text("transfer.remaining", { amount: bytes(size - received) })}</span>
      </div>
    </div>
  );
}

function UpdateRow({ platform, port }: { platform: IPlatformService; port: RedboxUpdatePort }) {
  const { text, date, intl, failureText } = useUpdateText();
  const { view, offer, downloading, check, cancel, download, showDetails } = useRedboxUpdate(
    platform,
    port,
  );
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const detailsButton = useRef<HTMLButtonElement | null>(null);
  const checkButton = useRef<HTMLButtonElement | null>(null);
  const snapshot = view?.snapshot;
  const simulated = snapshot?.mode === "simulation";
  const source = simulated
    ? text("source")
    : snapshot?.mode === "github"
      ? text("github.source")
      : null;
  const transfer = offer?.mode === "github" ? offer.download : undefined;
  const feedback = view?.checking
    ? text(view.cancelling ? "transfer.cancelling" : "checking")
    : view?.error
      ? failureText("error", view.error)
      : view?.cancelled
        ? text("cancelled")
        : offer
          ? text(simulated ? "available" : "github.available", { version: offer.version })
          : snapshot && snapshot.kind !== "idle" && snapshot.kind !== "error"
            ? text(snapshot.kind)
            : null;
  return (
    <SettingsRow
      searchId="settings.redboxUpdate"
      label={intl.formatMessage({ id: "settings.redboxUpdate" })}
      controlLayout="wide"
      description={
        <div className="min-w-0 space-y-1 wrap-anywhere">
          <p>
            {simulated
              ? text("simulation")
              : intl.formatMessage({ id: "settings.redboxUpdateDescription" })}
          </p>
          <div className="text-ui-sm leading-normal">
            <p>{text("version", { version: snapshot?.currentVersion ?? ZCODE_PRODUCT_VERSION })}</p>
            {source && <p>{source}</p>}
            <p>
              {text("last")}
              {date(snapshot?.lastCheckedAt) ?? text("never")}
            </p>
          </div>
          {feedback && (
            <p
              role={view?.error ? "alert" : "status"}
              className={view?.error ? "text-ui-sm text-destructive" : "text-ui-sm text-foreground"}
            >
              {feedback}
            </p>
          )}
          {offer && transfer && (
            <TransferStatus state={transfer} size={offer.size} cancelling={view?.cancelling} />
          )}
        </div>
      }
      control={
        <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
          {(view?.checking || downloading) && (
            <Button
              type="button"
              variant="ghost"
              className="rounded-lg"
              disabled={view?.cancelling}
              onClick={() => void cancel()}
              data-testid="redbox-update-cancel"
            >
              {downloading ? text("transfer.cancel") : intl.formatMessage({ id: "common.cancel" })}
            </Button>
          )}
          {offer && (
            <Dialog open={Boolean(view?.open)} onOpenChange={showDetails}>
              <Button
                ref={detailsButton}
                type="button"
                variant="outline"
                className="rounded-lg"
                data-testid="redbox-update-details"
                aria-haspopup="dialog"
                onClick={(event) => {
                  returnFocus.current = event.currentTarget;
                  showDetails(true);
                }}
              >
                {text("details")}
              </Button>
              <UpdateDetails
                offer={offer}
                enabled={canDownload(offer, port)}
                cancelling={view?.cancelling}
                onDownload={download}
                onCancel={cancel}
                restoreFocus={() => {
                  const trigger = returnFocus.current;
                  if (trigger?.isConnected && !trigger.disabled) trigger.focus();
                  else (detailsButton.current ?? checkButton.current)?.focus();
                }}
              />
            </Dialog>
          )}
          <Button
            type="button"
            variant="secondary"
            className="rounded-lg"
            ref={checkButton}
            data-testid="redbox-update-check"
            disabled={!view || view.checking || downloading}
            aria-busy={view?.checking}
            onClick={(event) => {
              returnFocus.current = event.currentTarget;
              void check();
            }}
          >
            {view?.error && view.error !== "stale"
              ? intl.formatMessage({ id: "common.retry" })
              : text("check")}
          </Button>
        </div>
      }
    />
  );
}

function UpdateDetails({
  offer,
  enabled,
  cancelling,
  onDownload,
  onCancel,
  restoreFocus,
}: {
  offer: AvailableUpdate;
  enabled: boolean;
  cancelling?: boolean;
  onDownload: () => Promise<void>;
  onCancel: () => Promise<void>;
  restoreFocus: () => void;
}) {
  const { text, bytes, date } = useUpdateText();
  const github = offer.mode === "github";
  const transfer = github ? offer.download : undefined;
  const active = transfer?.kind === "downloading";
  const retry = transfer?.kind === "failed" || transfer?.kind === "cancelled";
  const published = github ? date(offer.publishedAt) : null;
  return (
    <DialogContent
      className="max-h-[85dvh] overflow-y-auto wrap-anywhere sm:max-w-md"
      data-testid="redbox-update-dialog"
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        restoreFocus();
      }}
    >
      <DialogHeader className="pr-7">
        <DialogTitle>{text(github ? "github.title" : "title")}</DialogTitle>
        <DialogDescription>{text(github ? "github.source" : "source")}</DialogDescription>
      </DialogHeader>
      <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-1 text-ui-base">
        <dt className="text-foreground-subtle">{text("installed")}</dt>
        <dd className="text-right tabular-nums">{offer.currentVersion}</dd>
        <dt className="text-foreground-subtle">{text("target")}</dt>
        <dd className="text-right font-medium tabular-nums">{offer.version}</dd>
        {published && (
          <>
            <dt className="text-foreground-subtle">{text("github.published")}</dt>
            <dd className="text-right tabular-nums">{published}</dd>
          </>
        )}
        <dt className="text-foreground-subtle">{text(github ? "github.package" : "package")}</dt>
        <dd className="text-right tabular-nums">Windows x64 · {bytes(offer.size)}</dd>
      </dl>
      <div className="min-w-0 space-y-1">
        <p className="font-medium">{text(github ? "github.notes" : "notes")}</p>
        {/* 发布说明不在 v1 清单签名范围内。只呈现文本，不解析链接、Markdown 或 HTML。 */}
        <p
          dir="auto"
          className="max-h-40 overflow-y-auto whitespace-pre-wrap text-foreground-subtle wrap-anywhere"
        >
          {github ? offer.notes?.trim() || text("github.emptyNotes") : text("example")}
        </p>
      </div>
      <div className="space-y-1 text-ui-sm">
        <p>{text(github ? "github.verified" : "verified")}</p>
        <p className="text-foreground-subtle">
          {text(!github ? "demo" : enabled || transfer ? "github.downloadOnly" : "github.readOnly")}
        </p>
      </div>
      {transfer && <TransferStatus state={transfer} size={offer.size} cancelling={cancelling} />}
      <DialogFooter>
        <DialogClose asChild>
          <Button
            type="button"
            variant="outline"
            className="rounded-lg"
            data-testid="redbox-update-later"
          >
            {text(active ? "transfer.hide" : "later")}
          </Button>
        </DialogClose>
        {active ? (
          <Button
            type="button"
            variant="secondary"
            className="rounded-lg"
            disabled={cancelling}
            onClick={() => void onCancel()}
            data-testid="redbox-update-download-cancel"
          >
            {text(cancelling ? "transfer.cancelling" : "transfer.cancel")}
          </Button>
        ) : (
          <Button
            type="button"
            className="rounded-lg"
            data-testid="redbox-update-download"
            disabled={!enabled}
            onClick={() => void onDownload()}
          >
            {text(
              transfer?.kind === "downloaded"
                ? "transfer.done"
                : retry
                  ? "transfer.retry"
                  : "download",
            )}
          </Button>
        )}
      </DialogFooter>
    </DialogContent>
  );
}

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ZCODE_PRODUCT_FLAVOR,
  ZCODE_PRODUCT_VERSION,
  type IPlatformService,
  type RedboxUpdatePort,
  type RedboxUpdatePreview,
} from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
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
import type { PreviewError, RedboxUpdateSettingProps, SimulatedRelease } from "./contract.js";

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

interface View {
  readonly scope: object;
  readonly snapshot?: RedboxUpdatePreview;
  readonly checking?: boolean;
  readonly cancelled?: boolean;
  readonly error?: PreviewError;
  readonly open?: boolean;
}

async function release(port: RedboxUpdatePort, requestId: string) {
  try {
    await port.cancel(requestId);
  } catch {
    // 旧窗口可能已销毁。UI 已先作废此代，不让取消异常或迟到结果回填新窗口。
  }
}

function useUpdatePreview(platform: IPlatformService, port: RedboxUpdatePort) {
  const scope = useMemo(() => ({ platform, port }), [platform, port]);
  const [state, setState] = useState<View | null>(null);
  const active = useRef<string | null>(null);
  // 端口切换的首帧也不能露出上一窗口的版本、状态或已打开的弹窗。
  const view = state?.scope === scope ? state : null;
  useLayoutEffect(() => {
    let disposed = false;
    setState(null);
    async function read() {
      try {
        const snapshot = await scope.port.read();
        if (disposed) return;
        if (snapshot.mode !== "simulation") throw new Error("Unexpected update mode");
        setState({ scope, snapshot, error: snapshot.kind === "error" ? snapshot.code : undefined });
      } catch {
        if (!disposed) setState({ scope, error: "unavailable" });
      }
    }
    void read();
    return () => {
      disposed = true;
      const id = active.current;
      active.current = null;
      if (id) void release(scope.port, id);
    };
  }, [scope]);

  async function check() {
    if (!view || view.checking || active.current) return;
    const id = crypto.randomUUID();
    active.current = id;
    const previous = { scope, snapshot: view.snapshot };
    setState({ ...previous, checking: true });
    try {
      const result = await scope.port.check(id);
      if (active.current !== id) return;
      if (result.mode !== "simulation") throw new Error("Unexpected update mode");
      if (result.kind === "cancelled") {
        setState({ ...previous, cancelled: true });
      } else if (result.kind === "error") {
        // busy 只是本次请求未获准，不是完成记录；检查时间仅使用 Main 的已完成快照。
        setState({
          scope,
          snapshot: result.code === "busy" ? previous.snapshot : result,
          error: result.code,
        });
      } else {
        setState({ scope, snapshot: result, open: result.kind === "available" });
      }
    } catch {
      if (active.current === id) setState({ ...previous, error: "unavailable" });
    } finally {
      if (active.current === id) active.current = null;
    }
  }

  function cancel() {
    const id = active.current;
    if (!id || !view) return;
    active.current = null;
    setState({ scope, snapshot: view.snapshot, cancelled: true });
    void release(scope.port, id);
  }

  function showDetails(open: boolean) {
    if (view?.snapshot?.kind === "available" && !view.checking && !view.error) {
      setState({ ...view, open });
    }
  }
  return { view, check, cancel, showDetails };
}

function UpdateRow({ platform, port }: { platform: IPlatformService; port: RedboxUpdatePort }) {
  const { intl, locale } = useZCodeIntl();
  const { view, check, cancel, showDetails } = useUpdatePreview(platform, port);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const message = (id: string, version?: string) =>
    intl.formatMessage({ id: `settings.redboxUpdate.${id}` }, version ? { version } : undefined);
  const snapshot = view?.snapshot;
  const last = snapshot?.lastCheckedAt;
  const checked = last != null && Number.isFinite(new Date(last).getTime()) ? new Date(last) : null;
  const offer = snapshot?.kind === "available" && !view?.checking && !view?.error ? snapshot : null;
  const feedback = view?.checking
    ? message("checking")
    : view?.error
      ? message(`error.${view.error}`)
      : view?.cancelled
        ? message("cancelled")
        : offer
          ? message("available", offer.version)
          : snapshot && snapshot.kind !== "idle" && snapshot.kind !== "error"
            ? message(snapshot.kind)
            : null;
  return (
    <SettingsRow
      searchId="settings.redboxUpdate"
      label={intl.formatMessage({ id: "settings.redboxUpdate" })}
      controlLayout="wide"
      description={
        <div className="min-w-0 space-y-1 wrap-anywhere">
          <p>{intl.formatMessage({ id: "settings.redboxUpdateDescription" })}</p>
          <div className="text-ui-sm leading-normal">
            <p>{message("version", snapshot?.currentVersion ?? ZCODE_PRODUCT_VERSION)}</p>
            <p>{message("source")}</p>
            <p>
              {message("last")}
              {checked ? (
                <time dateTime={checked.toISOString()}>
                  {checked.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
                </time>
              ) : (
                message("never")
              )}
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
        </div>
      }
      control={
        <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
          {view?.checking && (
            <Button
              type="button"
              variant="ghost"
              className="rounded-lg"
              onClick={cancel}
              data-testid="redbox-update-cancel"
            >
              {intl.formatMessage({ id: "common.cancel" })}
            </Button>
          )}
          {offer && (
            <Dialog open={Boolean(view?.open)} onOpenChange={showDetails}>
              <Button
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
                {message("details")}
              </Button>
              <UpdateDetails offer={offer} restoreFocus={() => returnFocus.current?.focus()} />
            </Dialog>
          )}
          <Button
            type="button"
            variant="secondary"
            className="rounded-lg"
            data-testid="redbox-update-check"
            disabled={!view || view.checking}
            aria-busy={view?.checking}
            onClick={(event) => {
              returnFocus.current = event.currentTarget;
              void check();
            }}
          >
            {view?.error ? intl.formatMessage({ id: "common.retry" }) : message("check")}
          </Button>
        </div>
      }
    />
  );
}

function UpdateDetails({
  offer,
  restoreFocus,
}: {
  offer: SimulatedRelease;
  restoreFocus: () => void;
}) {
  const { intl, locale } = useZCodeIntl();
  const message = (id: string) => intl.formatMessage({ id: `settings.redboxUpdate.${id}` });
  const size = (offer.size / 1024 ** 2).toLocaleString(locale, { maximumFractionDigits: 1 });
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
        <DialogTitle>{message("title")}</DialogTitle>
        <DialogDescription>{message("source")}</DialogDescription>
      </DialogHeader>
      <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-1 text-ui-base">
        <dt className="text-foreground-subtle">{message("installed")}</dt>
        <dd className="text-right tabular-nums">{offer.currentVersion}</dd>
        <dt className="text-foreground-subtle">{message("target")}</dt>
        <dd className="text-right font-medium tabular-nums">{offer.version}</dd>
        <dt className="text-foreground-subtle">{message("package")}</dt>
        <dd className="text-right tabular-nums">Windows x64 · {size} MiB</dd>
      </dl>
      <div className="space-y-1">
        <p className="font-medium">{message("notes")}</p>
        <p className="text-foreground-subtle">{message("example")}</p>
      </div>
      <div className="space-y-1 text-ui-sm">
        <p>{message("verified")}</p>
        <p className="text-foreground-subtle">{message("demo")}</p>
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button
            type="button"
            variant="outline"
            className="rounded-lg"
            data-testid="redbox-update-later"
          >
            {message("later")}
          </Button>
        </DialogClose>
        <Button type="button" className="rounded-lg" data-testid="redbox-update-download" disabled>
          {message("download")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import { useBlocker, useLocation, useNavigate } from "react-router-dom";
import {
  contextSearch,
  readWorkContext,
  settingsHref,
  type WorkContext,
  type Theme,
} from "@service-arito/brand";
import type {
  SavedWorkContext,
  WorkContextSnapshot,
} from "@service-arito/brand/contracts";
import {
  contextSnapshotSchema,
  contextRevisionSchema,
  themeResponseSchema,
} from "../../shared/unified-contracts";
import { applyTheme } from "../lib/theme";
import { useNavigationGuard, useSessionRevalidation } from "@service-arito/ui";
import { api, ApiClientError, errorMessage, jsonBody } from "../lib/api";
import {
  AUTH_ERROR_PARAM,
  authErrorMessage,
  claimAutomaticSignIn,
  clearSignInAttempt,
  onSignedIn,
  suppressAutomaticSignIn,
} from "../lib/auth";
import {
  bannerLoginHref,
  resolveBannerTarget,
  targetContext,
  type TargetResolution,
} from "../lib/banner-context";
import type {
  ManagedBanner,
  ManagedCircle,
  ManagedWork,
  MediaGuidance,
  Session,
} from "../lib/types";

type Snapshot = {
  session: Session;
  works: ManagedWork[];
  circles: ManagedCircle[];
  banners: ManagedBanner[];
  revision: number;
  saved: WorkContextSnapshot | null;
  savedRevision: number | null;
  contextError: string | null;
};
const invalid: TargetResolution = {
  status: "invalid",
  target: null,
  selection: "",
  message: "作業対象の URL を確認して、表示範囲を選び直してください。",
};
export function useBannerWorkspace() {
  const location = useLocation();
  const navigate = useNavigate();
  const guard = useNavigationGuard();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const revision = useRef(0);
  const signedOut = useRef(false);
  const current = useRef(snapshot);
  current.current = snapshot;
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const hasSessionRef = useRef(false);
  const signingInRef = useRef(false);
  const [authError, setAuthError] = useState<string | null>(() => {
    const code = new URLSearchParams(location.search).get(AUTH_ERROR_PARAM);
    if (code === null) return null;
    suppressAutomaticSignIn();
    return authErrorMessage(code);
  });
  const authErrorRef = useRef(authError);
  authErrorRef.current = authError;
  useEffect(() => {
    const query = new URLSearchParams(location.search);
    if (!query.has(AUTH_ERROR_PARAM)) return;
    query.delete(AUTH_ERROR_PARAM);
    navigate(
      {
        pathname: location.pathname,
        search: query.size ? `?${query}` : "",
        hash: location.hash,
      },
      { replace: true },
    );
  }, [location.pathname, location.search, location.hash, navigate]);
  const confirmedRoute = useRef<string | null>(null);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const next =
      nextLocation.pathname + nextLocation.search + nextLocation.hash;
    if (confirmedRoute.current === next) {
      confirmedRoute.current = null;
      return false;
    }
    return (
      guard.dirty &&
      currentLocation.pathname +
        currentLocation.search +
        currentLocation.hash !==
        next
    );
  });
  const pendingBlock = useRef<string | null>(null);
  useEffect(() => {
    if (blocker.state !== "blocked") {
      pendingBlock.current = null;
      return;
    }
    if (pendingBlock.current === blocker.location.key) return;
    pendingBlock.current = blocker.location.key;
    guard.confirm(
      () => blocker.proceed(),
      () => blocker.reset(),
    );
  }, [blocker, guard.confirm]);

  function authenticate() {
    let href: string;
    try {
      href = bannerLoginHref(new URL(window.location.href));
    } catch (caught) {
      setError(errorMessage(caught));
      return;
    }
    guard.confirm(() => {
      clearSignInAttempt();
      guard.allowUnload();
      window.location.assign(href);
    });
  }
  const dirtyRef = useRef(guard.dirty);
  dirtyRef.current = guard.dirty;
  function signInAutomatically(): boolean {
    if (dirtyRef.current || signingInRef.current || !claimAutomaticSignIn()) return false;
    let href: string;
    try {
      href = bannerLoginHref(new URL(window.location.href));
    } catch {
      return false;
    }
    signingInRef.current = true;
    setSigningIn(true);
    guard.allowUnload();
    window.location.assign(href);
    return true;
  }
  function handleUnauthorized() {
    if (signedOut.current || signingInRef.current) return;
    if (!hasSessionRef.current && !authErrorRef.current && signInAutomatically()) return;
    setExpired(true);
  }
  useEffect(() => {
    const expiredSession = () => {
      handleUnauthorized();
    };
    window.addEventListener("banner:session-expired", expiredSession);
    return () =>
      window.removeEventListener("banner:session-expired", expiredSession);
  }, []);
  const refresh = useSessionRevalidation(
    async (signal) => {
      if (signedOut.current) return null;
      const startedRevision = revision.current;
      const bootstrap = await api<{
        session: Session;
        works: ManagedWork[];
        circles: ManagedCircle[];
        banners: ManagedBanner[];
        savedContext: {
          value: WorkContextSnapshot | null;
          revision: number | null;
          error: string | null;
        };
      }>("/bootstrap", { signal });
      const parsedSaved = bootstrap.savedContext.value
        ? contextSnapshotSchema.parse(bootstrap.savedContext.value)
        : null;
      return {
        session: bootstrap.session,
        works: bootstrap.works,
        circles: bootstrap.circles,
        banners: bootstrap.banners,
        revision: startedRevision,
        saved: parsedSaved,
        savedRevision: bootstrap.savedContext.revision,
        contextError: bootstrap.savedContext.error,
      };
    },
    (next) => {
      if (!next || signedOut.current) return;
      setSnapshot((previous) =>
        previous &&
        previous.session.account.id === next.session.account.id &&
        next.revision !== revision.current
          ? {
              ...next,
              session: previous.session,
              saved: previous.saved,
              savedRevision: previous.savedRevision,
              works: previous.works,
              banners: previous.banners,
            }
          : next,
      );
      // 手元の結果を優先して一覧を捨てたときは、他のメンバーの変更も拾えるよう、この取得が終わってから取り直す。
      // 取得中の再取得は同じ取得にまとめられるため、終わってから（次のタスクで）呼ぶ。
      if (next.revision !== revision.current)
        window.setTimeout(() => void refreshRef.current(), 0);
      if (
        next.revision === revision.current ||
        current.current?.session.account.id !== next.session.account.id
      )
        applyTheme(next.session.account.theme, true);
      hasSessionRef.current = true;
      signingInRef.current = false;
      setSigningIn(false);
      setExpired(false);
      setError(null);
      setAuthError(null);
      clearSignInAttempt();
    },
    (caught) => {
      if (caught instanceof ApiClientError && caught.status === 401) {
        handleUnauthorized();
        return;
      }
      setError(errorMessage(caught));
    },
  );
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(
    () =>
      onSignedIn(() => {
        signedOut.current = false;
        void refresh();
      }),
    [refresh],
  );
  const parsed = useMemo(() => {
    try {
      return {
        context: readWorkContext(
          "banner",
          new URL(location.pathname + location.search, window.location.origin),
        ),
        valid: true,
      };
    } catch {
      return { context: {} as WorkContext, valid: false };
    }
  }, [location.pathname, location.search]);
  const explicit =
    parsed.context.circleId !== undefined ||
    parsed.context.workId !== undefined;
  const resolution = useMemo(
    () =>
      !parsed.valid
        ? invalid
        : snapshot
          ? !explicit && snapshot.contextError
            ? { ...invalid, message: snapshot.contextError }
            : resolveBannerTarget(
                explicit
                  ? parsed.context
                  : snapshot.saved?.context
                    ? {
                        circleId: snapshot.saved.context.circleId,
                        ...(snapshot.saved.context.workId
                          ? { workId: snapshot.saved.context.workId }
                          : {}),
                      }
                    : {},
                snapshot.works,
                snapshot.circles,
                snapshot.session,
              )
          : null,
    [parsed, snapshot, explicit],
  );
  async function selectContext(value: NonNullable<SavedWorkContext>) {
    if (!snapshot || snapshot.savedRevision === null)
      throw new Error(
        snapshot?.contextError ?? "作業対象を読み込んでください。",
      );
    const next = resolveBannerTarget(
      {
        circleId: value.circleId,
        ...(value.workId ? { workId: value.workId } : {}),
      },
      snapshot.works,
      snapshot.circles,
      snapshot.session,
    );
    if (next.status !== "ready") throw new Error(next.message);
    await new Promise<void>((resolve, reject) =>
      guard.confirm(
        () => resolve(),
        () => reject(new Error("作業対象の変更を取り消しました。")),
      ),
    );
    const owner = snapshot.session.account.id;
    try {
      const saved = contextSnapshotSchema.parse(
        await api("/shared/work-context", {
          method: "PUT",
          ...jsonBody({
            context: value,
            expectedRevision: snapshot.savedRevision,
          }),
        }),
      );
      if (current.current?.session.account.id !== owner || signedOut.current)
        return;
      revision.current++;
      setSnapshot((previous) =>
        previous ? { ...previous, saved, savedRevision: saved.revision, contextError: null } : previous,
      );
      const search = contextSearch(targetContext(next.target), "banner");
      confirmedRoute.current = "/app" + search;
      navigate({ pathname: "/app", search });
    } catch (caught) {
      if (
        caught instanceof ApiClientError &&
        caught.code === "CONTEXT_CONFLICT"
      ) {
        const latest = contextSnapshotSchema.safeParse(caught.details);
        if (latest.success && current.current?.session.account.id === owner) {
          revision.current++;
          setSnapshot((previous) =>
            previous ? { ...previous, saved: latest.data, savedRevision: latest.data.revision } : previous,
          );
        }
      }
      throw caught;
    }
  }
  function setSelection(value: string) {
    if (!snapshot) return;
    const match = /^(work|circle):([A-Za-z0-9_-]{1,128})$/.exec(value);
    if (!match) return;
    const context =
      match[1] === "work" ? { workId: match[2]! } : { circleId: match[2]! };
    const next = resolveBannerTarget(
      context,
      snapshot.works,
      snapshot.circles,
      snapshot.session,
    );
    if (next.status !== "ready") {
      setError(next.message);
      return;
    }
    navigate({
      pathname: "/app",
      search: contextSearch(targetContext(next.target), "banner"),
    });
  }
  const selectedTarget = resolution?.target ?? null;
  const context = selectedTarget ? targetContext(selectedTarget) : null;
  function accountHref(path: "/app" | "/app/account" | "/app/account/profile" | "/app/account/security" | "/app/account/integrations") {
    if (!context) return "https://account.releasekit.example.com/app/circles";
    const returnTo = new URL(
      location.pathname + contextSearch(context, "banner"),
      "https://banner.releasekit.example.com",
    ).href;
    return settingsHref(path, context, "banner", returnTo);
  }
  function setBanners(update: SetStateAction<ManagedBanner[] | null>) {
    revision.current += 1;
    setSnapshot((previous) =>
      previous
        ? {
            ...previous,
            banners:
              (typeof update === "function"
                ? update(previous.banners)
                : update) ?? [],
          }
        : previous,
    );
  }
  function setMediaGuidance(
    workId: string,
    mediaGuidance: MediaGuidance | null,
  ) {
    revision.current += 1;
    setSnapshot((previous) =>
      previous
        ? {
            ...previous,
            works: previous.works.map((work) =>
              work.id === workId ? { ...work, mediaGuidance } : work,
            ),
          }
        : previous,
    );
  }
  async function saveTheme(theme: Theme) {
    const owner = current.current?.session.account.id;
    const result = themeResponseSchema.parse(
      await api("/shared/theme", { method: "PUT", ...jsonBody({ theme }) }),
    );
    if (signedOut.current || owner !== current.current?.session.account.id)
      return;
    revision.current++;
    applyTheme(result.theme, true);
    setSnapshot((previous) =>
      previous
        ? {
            ...previous,
            session: {
              ...previous.session,
              account: { ...previous.session.account, theme: result.theme },
            },
          }
        : previous,
    );
  }
  function clearWorkspace() {
    signedOut.current = true;
    hasSessionRef.current = false;
    signingInRef.current = false;
    setSigningIn(false);
    revision.current++;
    setSnapshot(null);
  }
  return {
    session: snapshot?.session ?? null,
    works: snapshot?.works ?? null,
    circles: snapshot?.circles ?? null,
    setMediaGuidance,
    banners: snapshot?.banners ?? null,
    setBanners,
    selectedTarget,
    selection: resolution?.selection ?? "",
    setSelection,
    context,
    contextError:
      resolution?.status === "invalid" ? resolution.message : null,
    error,
    expired,
    signingIn,
    authError,
    canMutate: !error && !expired,
    refresh,
    authenticate,
    accountHref,
    routeKey: location.pathname + location.search,
    requestedScope:
      parsed.context.circleId !== undefined && parsed.context.workId === undefined
        ? ("circle" as const)
        : ("work" as const),
    selectContext,
    saveTheme,
    clearWorkspace,
    contextLoadError: snapshot?.contextError ?? null,
  };
}

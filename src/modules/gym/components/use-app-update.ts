"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { appVersion, readAppVersion } from "../lib/app-version";

export function useAppUpdate(blocked: boolean) {
  const [available, setAvailable] = useState(false);
  const [status, setStatus] = useState<
    "idle" | "checking" | "current" | "offline" | "updating"
  >("idle");
  const flight = useRef(false);
  const checkedAt = useRef(0);
  const blockedNow = useRef(blocked);
  useEffect(() => {
    blockedNow.current = blocked;
  }, [blocked]);
  const check = useCallback(async (force = false) => {
    if (
      appVersion === "development" ||
      flight.current ||
      document.visibilityState === "hidden" ||
      (!force && Date.now() - checkedAt.current < 30_000)
    )
      return;
    flight.current = true;
    checkedAt.current = Date.now();
    setStatus("checking");
    try {
      const version = await readAppVersion();
      setAvailable(version !== appVersion);
      setStatus(version === appVersion ? "current" : "idle");
      if ("serviceWorker" in navigator)
        void navigator.serviceWorker
          .getRegistration("/academia")
          .then((registration) => registration?.update())
          .catch(() => {});
    } catch {
      setStatus("offline");
    } finally {
      flight.current = false;
    }
  }, []);
  useEffect(() => {
    const resume = () => void check();
    const reconnect = () => void check(true);
    queueMicrotask(resume);
    const timer = window.setInterval(resume, 60_000);
    window.addEventListener("focus", resume);
    window.addEventListener("online", reconnect);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", reconnect);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [check]);

  async function apply() {
    if (blocked || !available || flight.current || status === "updating")
      return;
    flight.current = true;
    setStatus("updating");
    try {
      await readAppVersion();
      if (blockedNow.current) setStatus("idle");
      else window.location.reload();
    } catch {
      setStatus("offline");
    } finally {
      flight.current = false;
    }
  }
  return {
    available,
    status,
    check,
    apply,
    version: appVersion === "development" ? "local" : appVersion.slice(0, 8),
  };
}

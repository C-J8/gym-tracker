"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { gymRequest, type LocalDraft } from "../lib/workout";

type Timer = {
  id: string;
  owner: string;
  workout: string;
  deadline: number | null;
  generation: number;
  warned: boolean;
  synced?: boolean;
};
type Config = { available: boolean; public_key: string | null };
const timerKey = "gym:rest-alarm:v1";
const deviceKey = "gym:push-device:v1";
const enabledKey = (owner: string) => `gym:rest-notifications:v1:${owner}`;

function readTimer(): Timer | null {
  try {
    const saved = JSON.parse(localStorage.getItem(timerKey) || "null");
    return saved &&
      Number.isSafeInteger(saved.generation) &&
      typeof saved.id === "string"
      ? saved
      : null;
  } catch {
    return null;
  }
}

function remember(timer: Timer) {
  try {
    localStorage.setItem(timerKey, JSON.stringify(timer));
  } catch {
    /* In-memory alarm remains available. */
  }
  void navigator.serviceWorker
    ?.getRegistration("/academia")
    .then((registration) => {
      registration?.active?.postMessage({
        type: "REST_ALERT_STATE",
        id: timer.deadline ? timer.id : null,
        generation: timer.generation,
      });
    });
}

function applicationKey(value: string): ArrayBuffer {
  const binary = atob(
    value.replaceAll("-", "+").replaceAll("_", "/") +
      "=".repeat((4 - (value.length % 4)) % 4),
  );
  return Uint8Array.from(binary, (character) => character.charCodeAt(0)).buffer;
}

export function useRestAlarm(
  draft: LocalDraft | null,
  owner: string | undefined,
  clock: number,
  offline: boolean,
  booting: boolean,
) {
  const [config, setConfig] = useState<Config | null>(null);
  const [subscription, setSubscription] = useState<string | null>(null);
  const [timer, setTimer] = useState<Timer | null>(null);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const nextGeneration = useRef(0);
  const ownerRef = useRef(owner);
  useEffect(() => {
    if (ownerRef.current !== owner) {
      const previous = readTimer();
      if (previous?.deadline)
        remember({
          ...previous,
          id: crypto.randomUUID(),
          generation: Math.max(Date.now(), previous.generation + 1),
          deadline: null,
        });
      queueMicrotask(() => {
        setSubscription(null);
        setConfig(null);
        setMessage("");
      });
    }
    ownerRef.current = owner;
  }, [owner]);

  const supported =
    typeof window !== "undefined" &&
    window.isSecureContext &&
    "Notification" in window &&
    "PushManager" in window &&
    "serviceWorker" in navigator;

  const armAudio = useCallback(() => {
    try {
      audio.current ||= new AudioContext();
      if (audio.current.state === "suspended") void audio.current.resume();
    } catch {
      /* The visual alarm works without audio support. */
    }
  }, []);

  const connect = useCallback(
    async (settings: Config, ask: boolean) => {
      if (!owner || !supported || !settings.available || !settings.public_key)
        return;
      if (ask && Notification.permission === "default")
        await Notification.requestPermission();
      if (Notification.permission !== "granted") {
        setMessage(
          "Permita notificações nas configurações do navegador para receber o aviso com a tela bloqueada.",
        );
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      let push = await registration.pushManager.getSubscription();
      if (!push && ask)
        push = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: applicationKey(settings.public_key),
        });
      if (!push) return;
      const keys = push.toJSON().keys;
      if (!keys)
        throw new Error(
          "Não foi possível preparar as notificações neste aparelho.",
        );
      const id = localStorage.getItem(deviceKey) || crypto.randomUUID();
      const result = await gymRequest<{ id: string }>(
        `notifications/subscriptions/${id}`,
        "PUT",
        { endpoint: push.endpoint, p256dh: keys.p256dh, auth: keys.auth },
      );
      if (ownerRef.current !== owner) return;
      localStorage.setItem(deviceKey, result.id);
      localStorage.setItem(enabledKey(owner), "true");
      if (ask) {
        const current = readTimer();
        if (current?.owner === owner) remember({ ...current, synced: false });
      }
      setSubscription(result.id);
      setMessage("");
    },
    [owner, supported],
  );

  useEffect(() => {
    if (!owner || offline || booting || !supported) return;
    let current = true;
    void gymRequest<Config>("notifications/config")
      .then(async (settings) => {
        if (!current) return;
        setConfig(settings);
        if (localStorage.getItem(enabledKey(owner)) === "true")
          await connect(settings, false);
      })
      .catch(() => {
        /* Opening the workout does not depend on notifications. */
      });
    return () => {
      current = false;
    };
  }, [owner, offline, booting, supported, connect]);

  const send = useCallback((value: Timer, client: string) => {
    queue.current = queue.current
      .catch(() => {})
      .then(async () => {
        if (ownerRef.current !== value.owner) return;
        await gymRequest(`notifications/rest/${client}`, "PUT", {
          id: value.id,
          generation: value.generation,
          workout_id: value.deadline ? value.workout : null,
          rest_until: value.deadline
            ? new Date(value.deadline).toISOString()
            : null,
        });
        const current = readTimer();
        if (current?.id === value.id) {
          current.synced = true;
          remember(current);
          setTimer(current);
          setMessage("");
        }
      })
      .catch(() =>
        setMessage(
          "O aviso com a tela bloqueada precisa de conexão. O timer continua neste aparelho.",
        ),
      );
  }, []);

  const deadline = draft && !draft.pendingAction ? draft.restUntil : null;
  const workout = draft?.workoutId;
  const pendingStart = !!draft?.startRequest;
  useEffect(() => {
    if (!owner || booting) return;
    const previous = readTimer();
    const unchanged =
      previous?.owner === owner &&
      previous.workout === workout &&
      previous.deadline === deadline;
    let next = unchanged ? previous : null;
    if (!next && (deadline || previous?.deadline)) {
      nextGeneration.current = Math.max(
        Date.now(),
        (previous?.generation || 0) + 1,
        nextGeneration.current + 1,
      );
      next = {
        id: crypto.randomUUID(),
        owner,
        workout: workout || "",
        deadline,
        generation: nextGeneration.current,
        warned: false,
      };
      remember(next);
    }
    queueMicrotask(() => setTimer(next));
    if (
      next &&
      subscription &&
      !offline &&
      (!next.deadline || !pendingStart) &&
      !next.synced &&
      (!next.deadline || next.deadline > Date.now())
    )
      send(next, subscription);
  }, [
    owner,
    workout,
    deadline,
    subscription,
    offline,
    booting,
    pendingStart,
    send,
  ]);

  useEffect(() => {
    const retry = () => {
      const current = readTimer();
      if (
        subscription &&
        current &&
        current.owner === owner &&
        !current.synced &&
        current.deadline &&
        current.deadline > Date.now()
      )
        send(current, subscription);
    };
    window.addEventListener("online", retry);
    window.addEventListener("focus", retry);
    return () => {
      window.removeEventListener("online", retry);
      window.removeEventListener("focus", retry);
    };
  }, [owner, subscription, send]);

  useEffect(() => {
    if (
      !timer?.deadline ||
      timer.owner !== owner ||
      timer.warned ||
      clock < timer.deadline
    )
      return;
    const next = { ...timer, warned: true };
    remember(next);
    queueMicrotask(() => setTimer(next));
    if (!subscription || !timer.synced) {
      navigator.vibrate?.([200, 100, 200]);
      const context = audio.current;
      if (context?.state === "running") {
        for (const delay of [0, 0.3]) {
          const oscillator = context.createOscillator(),
            gain = context.createGain();
          oscillator.frequency.value = 880;
          gain.gain.setValueAtTime(0.12, context.currentTime + delay);
          gain.gain.exponentialRampToValueAtTime(
            0.001,
            context.currentTime + delay + 0.22,
          );
          oscillator.connect(gain);
          gain.connect(context.destination);
          oscillator.start(context.currentTime + delay);
          oscillator.stop(context.currentTime + delay + 0.23);
        }
      }
    }
  }, [clock, timer, owner, subscription]);

  async function activate() {
    if (!config || working) return;
    armAudio();
    setWorking(true);
    try {
      await connect(config, true);
    } catch {
      setMessage(
        "Não foi possível ativar. Confira a permissão de notificações e tente novamente.",
      );
    } finally {
      setWorking(false);
    }
  }
  async function disable() {
    if (!owner || !subscription) return;
    setWorking(true);
    try {
      await gymRequest(`notifications/subscriptions/${subscription}`, "DELETE");
      localStorage.removeItem(enabledKey(owner));
      const registration = await navigator.serviceWorker.ready;
      await (await registration.pushManager.getSubscription())?.unsubscribe();
      setSubscription(null);
      setMessage("");
    } catch {
      setMessage("Conecte-se para desativar os avisos neste aparelho.");
    } finally {
      setWorking(false);
    }
  }
  return {
    armAudio,
    activate,
    disable,
    working,
    supported,
    available: config?.available,
    active: !!subscription,
    message,
    finished: !!deadline && clock >= deadline,
  };
}

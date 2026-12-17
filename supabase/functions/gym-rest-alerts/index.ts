import postgres from "postgres";
import * as webpush from "web-push";
import { timingSafeEqual } from "node:crypto";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, {
  max: 1,
  prepare: false,
  idle_timeout: 10,
  connect_timeout: 5,
});
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function trustedEndpoint(value: string) {
  const url = new URL(value);
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.hash &&
    (!url.port || url.port === "443") &&
    (url.hostname === "fcm.googleapis.com" ||
      url.hostname.endsWith(".push.services.mozilla.com") ||
      url.hostname === "web.push.apple.com" ||
      url.hostname.endsWith(".notify.windows.com"))
  );
}

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const credential = request.headers.get("x-gym-notify-key") || "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(credential))
    return new Response(null, { status: 401 });
  let stage = "configuration";
  try {
    const [config] =
      await sql`select public_key, private_key, dispatch_secret from public.notification_settings where id=1`;
    const supplied = new TextEncoder().encode(credential);
    const expected = new TextEncoder().encode(config?.dispatch_secret || "");
    if (
      !expected.length ||
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    )
      return new Response(null, { status: 401 });
    stage = "request";
    const raw = await request.text();
    if (raw.length > 4096) return new Response(null, { status: 413 });
    const payload = JSON.parse(raw);
    const vapidDetails = {
      subject: Deno.env.get("SUPABASE_URL")!,
      publicKey: config.public_key,
      privateKey: config.private_key,
    };
    if (payload.probe === true) {
      stage = "crypto-probe";
      const key = await crypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        true,
        ["deriveBits"],
      );
      const bytes = new Uint8Array(
        await crypto.subtle.exportKey("raw", key.publicKey),
      );
      const base64 = (input: Uint8Array) =>
        btoa(String.fromCharCode(...input))
          .replaceAll("+", "-")
          .replaceAll("/", "_")
          .replaceAll("=", "");
      const details = webpush.generateRequestDetails(
        {
          endpoint: "https://fcm.googleapis.com/fcm/send/test",
          keys: {
            p256dh: base64(bytes),
            auth: base64(crypto.getRandomValues(new Uint8Array(16))),
          },
        },
        "test",
        { vapidDetails },
      );
      return Response.json({
        configured: !!details.body && !!details.headers.Authorization,
      });
    }
    if (
      !Array.isArray(payload.ids) ||
      payload.ids.length > 10 ||
      payload.ids.some(
        (id: unknown) => typeof id !== "string" || !uuid.test(id),
      )
    )
      return new Response(null, { status: 400 });
    let delivered = 0;
    stage = "dispatch";
    for (const id of payload.ids) {
      await sql.begin(async (transaction) => {
        const [lock] = await transaction.unsafe(
          "select pg_try_advisory_xact_lock(hashtextextended($1,0)) as acquired",
          [id],
        );
        if (!lock.acquired) return;
        const [row] = await transaction.unsafe(
          `
          select r.id,r.generation,r.rest_until,p.endpoint,p.p256dh,p.auth
          from public.rest_reminders r join public.push_subscriptions p on p.id=r.subscription_id
          join public.access_sessions s on s.token_hash=r.session_hash
          join public.workouts w on w.id=r.workout_id
          where r.id=$1::uuid and not r.cancelled and r.delivered_at is null
            and r.rest_until between now()-interval '2 minutes' and now()
            and s.expires_at>now() and s.user_id=r.user_id and p.user_id=r.user_id
            and w.user_id=r.user_id and w.status='in_progress' and w.deleted_at is null`,
          [id],
        );
        if (!row || !trustedEndpoint(row.endpoint)) return;
        try {
          await webpush.sendNotification(
            {
              endpoint: row.endpoint,
              keys: { p256dh: row.p256dh, auth: row.auth },
            },
            JSON.stringify({
              id: row.id,
              generation: Number(row.generation),
              deadline: new Date(row.rest_until).getTime(),
            }),
            { vapidDetails, TTL: 120, urgency: "high", timeout: 8000 },
          );
          await transaction.unsafe(
            "update public.rest_reminders set delivered_at=now() where id=$1::uuid",
            [id],
          );
          delivered++;
        } catch (error) {
          const status =
            error && typeof error === "object" && "statusCode" in error
              ? error.statusCode
              : null;
          if (status === 404 || status === 410)
            await transaction.unsafe(
              "update public.rest_reminders set cancelled=true where id=$1::uuid",
              [id],
            );
          // Retry transient failures through the scheduler; never log subscriptions or keys.
        }
      });
    }
    return Response.json({ delivered });
  } catch (error) {
    console.error(
      "notification worker unavailable",
      stage,
      error instanceof Error ? error.name : "unknown",
    );
    return Response.json(
      { error: "Notification dispatch unavailable" },
      { status: 503 },
    );
  }
});

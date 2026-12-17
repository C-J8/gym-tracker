import * as webpush from "web-push";

Deno.test(
  "Web Push encrypts the generic reminder and authenticates with VAPID",
  async () => {
    const keys = webpush.generateVAPIDKeys();
    const subscriber = await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    );
    const bytes = new Uint8Array(
      await crypto.subtle.exportKey("raw", subscriber.publicKey),
    );
    const encode = (value: Uint8Array) =>
      btoa(String.fromCharCode(...value))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replaceAll("=", "");
    const payload = JSON.stringify({
      id: "synthetic-reminder",
      generation: 1,
      deadline: Date.now(),
    });
    const request = webpush.generateRequestDetails(
      {
        endpoint: "https://fcm.googleapis.com/fcm/send/synthetic",
        keys: {
          p256dh: encode(bytes),
          auth: encode(crypto.getRandomValues(new Uint8Array(16))),
        },
      },
      payload,
      {
        vapidDetails: {
          subject: "https://example.invalid",
          publicKey: keys.publicKey,
          privateKey: keys.privateKey,
        },
        TTL: 120,
        urgency: "high",
      },
    );
    if (!request.body || request.body.toString().includes("synthetic-reminder"))
      throw Error("Notification payload must be encrypted");
    if (!request.headers.Authorization?.startsWith("vapid "))
      throw Error("Missing VAPID authentication");
    if (Number(request.headers.TTL) !== 120)
      throw Error("Late notifications must expire");
  },
);

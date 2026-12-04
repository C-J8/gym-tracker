import { test } from "node:test";
import assert from "node:assert/strict";
import { inspectGymSharing } from "./gym-sharing.mjs";

const origin = "https://gym.example.ts.net";
const target = "http://127.0.0.1:3002";
const privateConfiguration = {
  TCP: { 443: { HTTPS: true } },
  Web: { "gym.example.ts.net:443": { Handlers: { "/": { Proxy: target } } } },
};

test("recognizes the owned private and public entry without changing configuration", () => {
  assert.deepEqual(inspectGymSharing({}, origin, target), {
    configured: false,
    public: false,
  });
  assert.deepEqual(inspectGymSharing(privateConfiguration, origin, target), {
    configured: true,
    public: false,
  });
  const publicConfiguration = {
    ...privateConfiguration,
    AllowFunnel: { "gym.example.ts.net:443": true },
  };
  assert.deepEqual(inspectGymSharing(publicConfiguration, origin, target), {
    configured: true,
    public: true,
  });
  assert.equal(privateConfiguration.AllowFunnel, undefined);
});

test("refuses to overwrite other services, ports, paths, file servers or public entries", () => {
  const variants = [
    { TCP: { 8443: { HTTPS: true } } },
    { TCP: { 443: { TCPForward: "localhost:5432" } } },
    {
      Web: {
        "other.example.ts.net:443": { Handlers: { "/": { Proxy: target } } },
      },
    },
    {
      Web: {
        "gym.example.ts.net:443": {
          Handlers: { "/planner": { Proxy: target } },
        },
      },
    },
    {
      Web: {
        "gym.example.ts.net:443": {
          Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } },
        },
      },
    },
    {
      Web: {
        "gym.example.ts.net:443": { Handlers: { "/": { Path: "E:/private" } } },
      },
    },
    { AllowFunnel: { "other.example.ts.net:443": true } },
  ];
  for (const configuration of variants)
    assert.throws(
      () => inspectGymSharing(configuration, origin, target),
      /outro servico/,
    );
});

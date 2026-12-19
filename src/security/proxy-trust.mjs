// Reverse-proxy trust policy for client IP and forwarded proto headers.
//
// Forwarded headers are only trusted from a configured proxy or a loopback
// proxy (the bundled Nginx deployment). Nginx overwrites X-Forwarded-For with
// $remote_addr and sets X-Real-IP, so spoofed client headers cannot alter
// rate limits or audit IPs.

import { isIP } from "node:net";

function truthy(value) {
  return /^(1|true|on|yes)$/i.test(String(value ?? "").trim());
}

function normalizeIp(raw) {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value) return null;
  if (value.includes(",")) value = value.split(",")[0].trim();
  if (value.startsWith("::ffff:")) value = value.slice(7);
  return isIP(value) ? value : null;
}

function isLoopback(raw) {
  const ip = normalizeIp(raw);
  return ip === "127.0.0.1" || ip === "::1";
}

export function trustProxyEnabled(req, env = process.env) {
  const configured = env.AETHER_TRUST_PROXY;
  if (configured !== undefined && String(configured).trim() !== "") return truthy(configured);
  return isLoopback(req?.socket?.remoteAddress);
}

export function clientIp(req, env = process.env) {
  const remote = req?.socket?.remoteAddress || "unknown";
  if (!trustProxyEnabled(req, env)) return remote;
  const realIp = normalizeIp(req.headers?.["x-real-ip"]);
  if (realIp) return realIp;
  const forwarded = normalizeIp(req.headers?.["x-forwarded-for"]);
  if (forwarded) return forwarded;
  return remote;
}

export function requestProto(req, env = process.env) {
  if (req?.socket?.encrypted) return "https";
  if (!trustProxyEnabled(req, env)) return "http";
  const proto = String(req.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return proto === "https" || proto === "http" ? proto : "http";
}

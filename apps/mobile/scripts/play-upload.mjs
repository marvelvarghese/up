#!/usr/bin/env node
// Uploads a signed Android App Bundle to Google Play's internal testing track
// (up-mesh MS-12), with the Play Developer API and nothing else: a service
// account's key signs a JWT (RS256, WebCrypto), which buys an access token;
// then an edit is opened, the bundle uploaded, the internal track pointed at
// it, and the edit committed.
//
//   PLAY_SERVICE_ACCOUNT='{"client_email":…,"private_key":…}' \
//     node apps/mobile/scripts/play-upload.mjs <app.aab> [package] [track]
//
// Prints step names and the version code only; never a key or a token.

import { readFileSync } from "node:fs";

const [aab, packageName = "com.sourceplane.up", track = "internal"] = process.argv.slice(2);
if (!aab) throw new Error("usage: play-upload.mjs <app.aab> [package] [track]");
const account = JSON.parse(process.env.PLAY_SERVICE_ACCOUNT ?? "null");
if (!account?.client_email || !account?.private_key) throw new Error("PLAY_SERVICE_ACCOUNT is not set");

const b64url = (bytes) => Buffer.from(bytes).toString("base64url");
const der = (pem) => Buffer.from(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""), "base64");

async function accessToken() {
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = account.token_uri ?? "https://oauth2.googleapis.com/token";
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({ iss: account.client_email, scope: "https://www.googleapis.com/auth/androidpublisher", aud: tokenUri, iat: now, exp: now + 3600 }),
  );
  const key = await crypto.subtle.importKey("pkcs8", der(account.private_key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = b64url(new Uint8Array(await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, key, new TextEncoder().encode(`${head}.${claims}`))));
  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claims}.${sig}` }),
  });
  if (!res.ok) throw new Error(`token: HTTP ${res.status}`);
  return (await res.json()).access_token;
}

const token = await accessToken();
const api = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}`;
const call = async (step, url, init = {}) => {
  const res = await fetch(url, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
  if (!res.ok) throw new Error(`${step}: HTTP ${res.status} ${await res.text()}`);
  console.log(`✓ ${step}`);
  return res.json();
};

const edit = await call("open edit", `${api}/edits`, { method: "POST" });
const bundle = await call(
  "upload bundle",
  `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${packageName}/edits/${edit.id}/bundles?uploadType=media`,
  { method: "POST", headers: { "content-type": "application/octet-stream" }, body: readFileSync(aab) },
);
await call(`point ${track} at ${bundle.versionCode}`, `${api}/edits/${edit.id}/tracks/${track}`, {
  method: "PUT",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ track, releases: [{ status: "completed", versionCodes: [String(bundle.versionCode)] }] }),
});
await call("commit edit", `${api}/edits/${edit.id}:commit`, { method: "POST" });
console.log(`uploaded version ${bundle.versionCode} to ${track}`);

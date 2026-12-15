// Loads the built module for the Node tests.
//
// UP_CRYPTO_PKG points the tests at another build of the module (CI sets it
// to the one it has just built from source); by default they run against the
// committed pkg/.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const pkgDir = path.resolve(process.env.UP_CRYPTO_PKG ?? path.join(here, "..", "pkg"));

const glue = await import(pathToFileURL(path.join(pkgDir, "up_crypto.js")).href);
glue.initSync({ module: readFileSync(path.join(pkgDir, "up_crypto_bg.wasm")) });

export const { CryptoStore, compareFingerprints, libsignalVersion, NoiseHandshake, noiseGenerateKeyPair, noisePattern, ed25519Verify, ed25519GenerateKeyPair, ed25519Sign } = glue;

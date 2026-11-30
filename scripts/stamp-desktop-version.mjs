#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const version = process.argv[2];
if (!version) {
  console.error("Usage: node scripts/stamp-desktop-version.mjs <version>");
  process.exit(1);
}

const rootDir = path.resolve(import.meta.dirname, "..");
const desktopDir = path.join(rootDir, "apps", "desktop");

const tauriConfPath = path.join(desktopDir, "src-tauri", "tauri.conf.json");
const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf8"));
tauriConf.version = version;
fs.writeFileSync(tauriConfPath, JSON.stringify(tauriConf, null, 2) + "\n");

const cargoPath = path.join(desktopDir, "src-tauri", "Cargo.toml");
const cargo = fs.readFileSync(cargoPath, "utf8");
const updatedCargo = cargo.replace(/^version = ".*"$/m, `version = "${version}"`);
if (updatedCargo === cargo && !cargo.includes(`version = "${version}"`)) {
  console.error("Failed to stamp version in apps/desktop/src-tauri/Cargo.toml");
  process.exit(1);
}
fs.writeFileSync(cargoPath, updatedCargo);

const lockPath = path.join(rootDir, "Cargo.lock");
const lock = fs.readFileSync(lockPath, "utf8");
const updatedLock = lock.replace(
  /(\[\[package\]\]\r?\nname = "orch"\r?\nversion = ")[^"]+(")/,
  `$1${version}$2`,
);
if (
  updatedLock === lock &&
  !lock.includes(`name = "orch"\nversion = "${version}"`) &&
  !lock.includes(`name = "orch"\r\nversion = "${version}"`)
) {
  console.error("Failed to stamp orch version in Cargo.lock");
  process.exit(1);
}
fs.writeFileSync(lockPath, updatedLock);

const pkgPath = path.join(desktopDir, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
pkg.version = version;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

console.log(`Stamped desktop version ${version}`);

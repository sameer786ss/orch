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
const uiDir = path.join(rootDir, "apps", "ui");

const stampJson = (filePath) => {
  const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
  data.version = version;
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n");
};

stampJson(path.join(desktopDir, "src-tauri", "tauri.conf.json"));
stampJson(path.join(desktopDir, "package.json"));
stampJson(path.join(uiDir, "package.json"));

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

console.log(`Stamped desktop & ui version ${version}`);

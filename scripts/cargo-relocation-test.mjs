import assert from "node:assert/strict";
import { isSafeCargoRelocation } from "./cargo-relocation.mjs";

const fixture = {
  oldWorkspace: '[workspace]\nmembers = ["src"]\n',
  newWorkspace: '[workspace]\nmembers = ["programs/*"]\n',
  oldProgram: '[lib]\npath = "lib.rs"\n[dependencies]\na = "1"\n',
  newProgram: '[lib]\n[dependencies]\na = "1"\n\n[dev-dependencies]\nserde_json = "1"\n',
  oldLock: '[[package]]\nname = "serde_json"\nversion = "1.0.0"\n\n[[package]]\nname = "solsus-solana"\nversion = "0.1.0"\ndependencies = [\n "a",\n]\n',
  newLock: '[[package]]\nname = "serde_json"\nversion = "1.0.0"\n\n[[package]]\nname = "solsus-solana"\nversion = "0.1.0"\ndependencies = [\n "a",\n "serde_json",\n]\n',
};
assert(isSafeCargoRelocation(fixture));
assert(!isSafeCargoRelocation({ ...fixture, newLock: fixture.newLock.replace('version = "1.0.0"', 'version = "1.0.1"') }));
assert(!isSafeCargoRelocation({ ...fixture, newProgram: fixture.newProgram + 'malicious = "1"\n' }));
assert(!isSafeCargoRelocation({ ...fixture, oldLock: fixture.oldLock.replace('name = "serde_json"', 'name = "other"') }));
console.log("Cargo relocation review checks passed");

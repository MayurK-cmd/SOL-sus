// Fail closed unless the move preserves every Cargo manifest and locked package,
// except for adding an already-locked serde_json as a test-only dependency.
export function isSafeCargoRelocation({ oldWorkspace, newWorkspace, oldProgram, newProgram, oldLock, newLock }) {
  const workspace = oldWorkspace.replace('members = ["src"]', 'members = ["programs/*"]');
  const program = oldProgram.replace('path = "lib.rs"\n', "").trimEnd() + '\n\n[dev-dependencies]\nserde_json = "1"\n';
  const expectedLock = oldLock.replace(/(name = "solsus-solana"\nversion = "[^"\n]+"\ndependencies = \[\n(?: [^\n]+\n)*?)(\])/,
    '$1 "serde_json",\n$2');
  return workspace === newWorkspace && program === newProgram &&
    oldLock.includes('name = "serde_json"\n') && expectedLock !== oldLock && expectedLock === newLock;
}

#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { constants as osConstants, homedir } from "node:os";
import { join } from "node:path";

// @table:decisions id=governance.gates object=GovernanceRuntime module=governance
const gates = [
  { state: "command", fact: "block", op: "propagate", stream: "stderr" },
  { state: "command", fact: "warn", op: "ignore", stream: "stderr" },
  { state: "command", fact: "info", op: "ignore", stream: "stdout" },
];
const rules = gates.map(({ state, fact, op, stream }) => ({
  when: { state, severity: fact }, plan: { exit: op, stream },
}));
const exits = { propagate: code => code, ignore: () => 0 };

function usage(message) {
  if (message) console.error(`run-gate: ${message}`);
  const levels = rules.map(row => row.when.severity).join("|");
  console.error(`usage: run-gate.mjs --severity <${levels}> --name <gate> -- <command> [args...]`);
  process.exit(2);
}

const args = process.argv.slice(2);
const separator = args.indexOf("--");
if (separator < 0) usage("missing command separator --");

const options = args.slice(0, separator);
const command = args.slice(separator + 1);
let severity;
let name;

for (let index = 0; index < options.length; index += 1) {
  const option = options[index];
  if (option === "--severity") {
    severity = options[++index];
  } else if (option === "--name") {
    name = options[++index];
  } else {
    usage(`unknown option ${option}`);
  }
}

const decision = spawnSync(join(homedir(), ".cargo", "bin", "appsdk-table-engine"), [], {
  input: JSON.stringify({ facts: { state: "command", severity: severity ?? null }, rules }),
  encoding: "utf8",
});
if (decision.status !== 0 || decision.error) {
  const reason = decision.error?.message ?? (decision.stderr.trim() || decision.signal || `exit ${decision.status}`);
  if (reason === "TABLE_NO_MATCH") usage(`invalid severity ${severity ?? "<missing>"}`);
  console.error(`run-gate: appsdk-table-engine: ${reason}`);
  process.exit(2);
}
const plan = JSON.parse(decision.stdout);
if (!["stdout", "stderr"].includes(plan?.stream) || !Object.hasOwn(exits, plan.exit)) {
  console.error("run-gate: invalid engine plan");
  process.exit(2);
}
if (!name) usage("missing gate name");
if (command.length === 0) usage("missing command");

const result = spawnSync(command[0], command.slice(1), { stdio: "inherit" });
const signalNumber = result.signal ? osConstants.signals[result.signal] : undefined;
const exitCode = result.status ?? (signalNumber ? 128 + signalNumber : 1);
if (exitCode === 0 && !result.error) process.exit(0);

const label = severity.toUpperCase();
const detail = result.error
  ? result.error.message
  : result.signal
    ? `signal ${result.signal} (exit ${exitCode})`
    : `exit ${exitCode}`;
const line = `[${label}] ${name}: ${detail}\n`;
process[plan.stream].write(line);
process.exitCode = exits[plan.exit](exitCode);

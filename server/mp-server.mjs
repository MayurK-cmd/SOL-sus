// Keep the existing `node server/mp-server.mjs` entry point in production.
import { require as load } from "tsx/cjs/api";
load("./multiplayer.ts", import.meta.url).startServer({ aiMatch: process.argv.includes("--ai-match") });

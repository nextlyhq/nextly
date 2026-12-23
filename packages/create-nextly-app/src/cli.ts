#!/usr/bin/env node

import { buildProgram } from "./program";

// The program lives in program.ts so tests can run it without this entry.
// Handed the arguments the person typed, as tests hand them, so the command
// the JSON document echoes is theirs, without node's own path in front.
void buildProgram().parseAsync(process.argv.slice(2), { from: "user" });

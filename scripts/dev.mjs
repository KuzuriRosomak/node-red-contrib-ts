import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const cwd = fileURLToPath(new URL("../", import.meta.url));
const children = [
    spawn(process.execPath, [require.resolve("typescript/bin/tsc"), "--noEmit", "--watch"], {
        cwd, stdio: "inherit"
    }),
    spawn(process.execPath, ["esbuild.config.mjs", "--watch"], {
        cwd, stdio: "inherit"
    })
];

let stopping = false;
function stop(code) {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) child.kill();
    }
}

for (const child of children) {
    child.on("error", error => {
        console.error(error);
        stop(1);
    });
    // Both watchers are expected to run until interrupted.
    child.on("exit", code => {
        if (!stopping) stop(code || 1);
    });
}

process.once("SIGINT", () => stop(130));
process.once("SIGTERM", () => stop(143));

import { parentPort, workerData } from "node:worker_threads";
import { analyzeLint } from "./lint";

void analyzeLint(workerData.input, workerData.settings).then(result => parentPort?.postMessage(result),
    () => parentPort?.postMessage({ status: 422, body: { error: "Typed lint worker failed" } }));

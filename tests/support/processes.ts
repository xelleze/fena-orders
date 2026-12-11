import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { rejectAfter, waitFor } from "./wait";

type LogLine = Record<string, unknown> & { msg?: string };

export type ShutdownMethod = "SIGTERM" | "SIGINT" | "shutdown message";

export type ServiceProcess = {
    child: ChildProcess;
    logs: LogLine[];
    stderr: string[];
    exited: Promise<[number | null, NodeJS.Signals | null]>;
};

export const API_DIRECTORY = fileURLToPath(new URL("../../apps/api", import.meta.url));
export const WORKER_DIRECTORY = fileURLToPath(new URL("../../apps/worker", import.meta.url));

export const SHUTDOWN_METHODS: readonly ShutdownMethod[] =
    process.platform === "win32" ? ["shutdown message"] : ["SIGTERM", "SIGINT"];

export function spawnService(
    directory: string,
    entry: string,
    env: Record<string, string>,
): ServiceProcess {
    const child = spawn(process.execPath, ["--import", "tsx", entry], {
        cwd: directory,
        env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, TZ: "UTC", ...env },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
    });

    const logs: LogLine[] = [];
    let buffered = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
        buffered += chunk;
        const lines = buffered.split("\n");
        buffered = lines.pop() ?? "";
        for (const line of lines) if (line.trim()) logs.push(JSON.parse(line) as LogLine);
    });
    const stderr: string[] = [];
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => stderr.push(chunk));

    const exited = once(child, "exit") as Promise<[number | null, NodeJS.Signals | null]>;
    return { child, logs, stderr, exited };
}

export function waitForLog(service: ServiceProcess, message: string, timeoutMs = 30_000) {
    return waitFor(() => service.logs.find((line) => line.msg === message), {
        timeoutMs,
        description: () => `"${message}" (stderr: ${service.stderr.join("")})`,
    });
}

export function requestShutdown(service: ServiceProcess, method: ShutdownMethod) {
    if (method === "shutdown message") service.child.send("shutdown");
    else service.child.kill(method);
}

export async function waitForExit(service: ServiceProcess, timeoutMs: number) {
    const [code, signal] = await Promise.race([
        service.exited,
        rejectAfter(timeoutMs, `process did not exit within ${timeoutMs}ms`),
    ]);
    return { code, signal };
}

export function killIfRunning(service: ServiceProcess | undefined) {
    if (service && service.child.exitCode === null && service.child.signalCode === null) {
        service.child.kill("SIGKILL");
    }
}

export async function freePort() {
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    server.close();
    if (address === null || typeof address === "string") throw new Error("no port assigned");
    return address.port;
}

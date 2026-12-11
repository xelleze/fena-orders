export function onShutdownRequest(shutdown: (reason: string) => Promise<void>) {
    let requested = false;
    const request = (reason: string) => {
        if (requested) return;
        requested = true;
        void shutdown(reason);
    };

    process.once("SIGINT", () => request("SIGINT"));
    process.once("SIGTERM", () => request("SIGTERM"));

    // Windows has no POSIX signals; process managers there (and the integration tests) ask over IPC.
    if (process.channel) {
        process.channel.unref();
        process.on("message", (message) => {
            if (message === "shutdown") request("shutdown message");
        });
    }
}

type LogFn = (details: Record<string, unknown>, message: string) => void;

/** The subset of the Pino API the application layer logs through. */
export type Logger = { debug: LogFn; info: LogFn; warn: LogFn; error: LogFn };

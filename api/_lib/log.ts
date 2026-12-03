/**
 * Structured JSON logging, one event per line. Logs describe the work, never its content:
 * fields whose names look sensitive are redacted, and strings are stripped of control characters
 * so external input cannot forge extra log lines.
 */
/* eslint-disable no-console -- this module is the one place that writes to the console */

type FieldValue = string | number | boolean | null | undefined;
export type LogFields = Record<string, FieldValue>;

const SENSITIVE = /token|secret|password|passwd|key|cookie|authorization|cursor|uri/i;
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const CONTROL = /[\u0000-\u001F\u007F]/g;
const MAX_STRING = 200;

function clean(fields: LogFields): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  for (const [name, value] of Object.entries(fields)) {
    if (SENSITIVE.test(name)) {
      out[name] = '[redacted]';
    } else if (typeof value === 'string') {
      out[name] = value.replace(CONTROL, ' ').slice(0, MAX_STRING);
    } else {
      out[name] = value;
    }
  }
  return out;
}

function write(level: 'info' | 'warn' | 'error', event: string, fields: LogFields): void {
  const line = JSON.stringify({
    level,
    event: event.replace(CONTROL, ' '),
    time: new Date().toISOString(),
    ...clean(fields),
  });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export const log = {
  info: (event: string, fields: LogFields = {}) => {
    write('info', event, fields);
  },
  warn: (event: string, fields: LogFields = {}) => {
    write('warn', event, fields);
  },
  error: (event: string, fields: LogFields = {}) => {
    write('error', event, fields);
  },
};

/** Safe summary of an unknown error for logs: its name and a trimmed message, never a stack. */
export function errorFields(error: unknown): LogFields {
  if (error instanceof Error) return { errorName: error.name, errorMessage: error.message };
  return { errorName: 'non-error', errorMessage: typeof error };
}

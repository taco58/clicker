import dotenv from 'dotenv';

export const VALID_CHOICES = ['A', 'B', 'C', 'D', 'E'] as const;
export type Choice = (typeof VALID_CHOICES)[number];

export interface Config {
  courseName?: string;
  courseUrl?: string;
  targetChoice: Choice;
  durationMinutes: number;
  minDelayMs: number;
  maxDelayMs: number;
  pollIntervalMs: number;
  discordWebhookUrl?: string;
  iclickerEmail?: string;
  iclickerPassword?: string;
  userDataDir: string;
  logsDir: string;
}

export interface LoadConfigOptions {
  requireCourse?: boolean;
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  loadDotenv?: boolean;
}

function parseCliArgs(argv: string[]): Record<string, string> {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;

    const eqIndex = token.indexOf('=');
    if (eqIndex !== -1) {
      const key = token.slice(2, eqIndex);
      const val = token.slice(eqIndex + 1);
      args[key] = val;
    } else {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args[key] = next;
        i++;
      } else {
        args[key] = 'true';
      }
    }
  }
  return args;
}

function parsePositiveInt(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid ${name}: "${value}". Expected a non-negative integer.`);
  }
  return parsed;
}

export function loadConfig(options: LoadConfigOptions = {}): Config {
  const {
    requireCourse = true,
    argv = process.argv.slice(2),
    env = process.env,
    loadDotenv = true,
  } = options;

  if (loadDotenv) {
    dotenv.config({ quiet: true });
  }

  const cli = parseCliArgs(argv);

  const courseName = (cli['course'] ?? cli['course-name'] ?? env.COURSE_NAME)?.trim() || undefined;
  const courseUrl = (cli['course-url'] ?? env.COURSE_URL)?.trim() || undefined;

  if (requireCourse && !courseName && !courseUrl) {
    throw new Error('Either COURSE_NAME (--course) or COURSE_URL (--course-url) must be provided.');
  }

  const rawChoice = (cli['choice'] ?? env.TARGET_CHOICE ?? 'A').trim().toUpperCase();
  if (!VALID_CHOICES.includes(rawChoice as Choice)) {
    throw new Error(`Invalid TARGET_CHOICE: "${rawChoice}". Must be one of ${VALID_CHOICES.join(', ')}.`);
  }
  const targetChoice = rawChoice as Choice;

  const durationMinutes = parsePositiveInt(
    cli['duration'] ?? env.DURATION_MINUTES,
    60,
    'DURATION_MINUTES',
  );
  if (durationMinutes <= 0) {
    throw new Error('DURATION_MINUTES must be greater than 0.');
  }

  const minDelayMs = parsePositiveInt(cli['min-delay'] ?? env.MIN_DELAY_MS, 2000, 'MIN_DELAY_MS');
  const maxDelayMs = parsePositiveInt(cli['max-delay'] ?? env.MAX_DELAY_MS, 6000, 'MAX_DELAY_MS');
  if (maxDelayMs < minDelayMs) {
    throw new Error(`MAX_DELAY_MS (${maxDelayMs}) must be >= MIN_DELAY_MS (${minDelayMs}).`);
  }

  const pollIntervalMs = parsePositiveInt(
    cli['poll-interval'] ?? env.POLL_INTERVAL_MS,
    1500,
    'POLL_INTERVAL_MS',
  );
  if (pollIntervalMs <= 0) {
    throw new Error('POLL_INTERVAL_MS must be greater than 0.');
  }

  const discordWebhookUrl =
    (cli['webhook'] ?? env.DISCORD_WEBHOOK_URL)?.trim() || undefined;
  if (!discordWebhookUrl && requireCourse) {
    console.warn('[config] DISCORD_WEBHOOK_URL is not set; Discord notifications are disabled.');
  }

  const iclickerEmail = (cli['email'] ?? env.ICLICKER_EMAIL)?.trim() || undefined;
  const iclickerPassword = (cli['password'] ?? env.ICLICKER_PASSWORD) || undefined;

  const userDataDir = (cli['user-data-dir'] ?? env.USER_DATA_DIR)?.trim() || './user-data';
  const logsDir = (cli['logs-dir'] ?? env.LOGS_DIR)?.trim() || './logs';

  return {
    courseName,
    courseUrl,
    targetChoice,
    durationMinutes,
    minDelayMs,
    maxDelayMs,
    pollIntervalMs,
    discordWebhookUrl,
    iclickerEmail,
    iclickerPassword,
    userDataDir,
    logsDir,
  };
}

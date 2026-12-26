export type MigrationCommand =
  | { command: 'up' }
  | { command: 'status' }
  | { command: 'down'; steps: number; allowDestructive: boolean };

const MAX_ROLLBACK_STEPS = 1000;

function parseSteps(value: string | undefined): number {
  if (value === undefined || !/^[0-9]+$/.test(value)) {
    throw new Error('--steps requires a positive integer');
  }

  const steps = Number(value);
  if (!Number.isSafeInteger(steps) || steps < 1 || steps > MAX_ROLLBACK_STEPS) {
    throw new Error(`--steps must be between 1 and ${MAX_ROLLBACK_STEPS}`);
  }

  return steps;
}

export function parseMigrationCommand(args: readonly string[]): MigrationCommand {
  const [command = 'up', ...options] = args;

  if (command === 'up' || command === 'status') {
    if (options.length > 0) {
      throw new Error(`Migration command "${command}" does not accept options`);
    }
    return { command };
  }

  if (command !== 'down') {
    throw new Error(`Unknown migration command: ${command}. Use "up", "status", or "down".`);
  }

  let steps: number | null = null;
  let allowDestructive = false;

  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--allow-destructive') {
      if (allowDestructive) {
        throw new Error('Duplicate option: --allow-destructive');
      }
      allowDestructive = true;
      continue;
    }

    if (option === '--steps') {
      if (steps !== null) {
        throw new Error('Duplicate option: --steps');
      }
      steps = parseSteps(options[index + 1]);
      index += 1;
      continue;
    }

    if (option?.startsWith('--steps=')) {
      if (steps !== null) {
        throw new Error('Duplicate option: --steps');
      }
      steps = parseSteps(option.slice('--steps='.length));
      continue;
    }

    throw new Error(`Unknown down migration option: ${option ?? ''}`);
  }

  return {
    command: 'down',
    steps: steps ?? 1,
    allowDestructive,
  };
}

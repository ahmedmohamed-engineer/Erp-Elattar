import { parseMigrationCommand } from './migration-command';

describe('parseMigrationCommand', () => {
  it('defaults to up and accepts status', () => {
    expect(parseMigrationCommand([])).toEqual({ command: 'up' });
    expect(parseMigrationCommand(['up'])).toEqual({ command: 'up' });
    expect(parseMigrationCommand(['status'])).toEqual({ command: 'status' });
  });

  it('parses down options in either order', () => {
    expect(parseMigrationCommand(['down'])).toEqual({
      command: 'down',
      steps: 1,
      allowDestructive: false,
    });
    expect(parseMigrationCommand(['down', '--steps', '2', '--allow-destructive'])).toEqual({
      command: 'down',
      steps: 2,
      allowDestructive: true,
    });
    expect(parseMigrationCommand(['down', '--steps=3'])).toEqual({
      command: 'down',
      steps: 3,
      allowDestructive: false,
    });
  });

  it.each([
    [['sideways'], /Unknown migration command/],
    [['up', '--steps', '1'], /does not accept options/],
    [['status', '--allow-destructive'], /does not accept options/],
    [['down', '--steps'], /--steps requires a positive integer/],
    [['down', '--steps', '0'], /must be between 1 and 1000/],
    [['down', '--steps=-1'], /requires a positive integer/],
    [['down', '--steps', '1.5'], /requires a positive integer/],
    [['down', '--steps', '1', '--steps', '2'], /Duplicate option/],
    [['down', '--allow-destructive', '--allow-destructive'], /Duplicate option/],
    [['down', '--unknown'], /Unknown down migration option/],
  ])('rejects invalid arguments %p', (args, pattern) => {
    expect(() => parseMigrationCommand(args)).toThrow(pattern);
  });
});

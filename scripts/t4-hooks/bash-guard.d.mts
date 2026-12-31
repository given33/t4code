export function inspectBashCommand(commandText: unknown): string | null;
export function parseShellCommands(text: string): {
  commands: string[][];
  redirects: string[];
};

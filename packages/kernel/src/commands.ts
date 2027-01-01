import type {
  CommandContext,
  CommandDefinition,
  CommandRegistryLike,
  Disposable,
  InwardKernel,
} from './types.ts';

function validateArgsAgainstSchema(
  args: unknown,
  schema: Record<string, unknown>,
): string | null {
  const expectedType = schema.type;
  if (expectedType === 'object') {
    if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) {
      return 'Expected object arguments';
    }
    const obj = (args ?? {}) as Record<string, unknown>;
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const key of required) {
      if (typeof key === 'string' && !(key in obj)) {
        return `Missing required argument "${key}"`;
      }
    }
    const properties =
      schema.properties && typeof schema.properties === 'object'
        ? (schema.properties as Record<string, Record<string, unknown>>)
        : null;
    if (properties) {
      for (const [key, propSchema] of Object.entries(properties)) {
        if (!(key in obj) || obj[key] === undefined) continue;
        const propType = propSchema?.type;
        if (typeof propType === 'string') {
          const val = obj[key];
          if (propType === 'array' && !Array.isArray(val)) {
            return `Argument "${key}" must be an array`;
          }
          if (propType !== 'array' && typeof val !== propType) {
            return `Argument "${key}" must be of type ${propType}`;
          }
        }
      }
    }
  }
  return null;
}

/**
 * Self-describing command registry supporting `when` availability filtering
 * and JSON Schema `argsSchema` validation.
 */
export class CommandRegistry implements CommandRegistryLike {
  private readonly commands = new Map<string, CommandDefinition<unknown>>();
  private readonly getKernel: () => InwardKernel;

  constructor(getKernel: () => InwardKernel) {
    this.getKernel = getKernel;
  }

  register<TArgs = unknown>(cmd: CommandDefinition<TArgs>): Disposable {
    const wrapped = cmd as CommandDefinition<unknown>;
    this.commands.set(cmd.id, wrapped);

    return {
      dispose: () => {
        if (this.commands.get(cmd.id) === wrapped) {
          this.commands.delete(cmd.id);
        }
      },
    };
  }

  get(id: string): CommandDefinition | undefined {
    return this.commands.get(id);
  }

  list(ctx?: CommandContext): CommandDefinition[] {
    const all = Array.from(this.commands.values());
    if (!ctx) return all;
    return all.filter((cmd) => !cmd.when || cmd.when(ctx));
  }

  async execute<TArgs = unknown>(
    id: string,
    args?: TArgs,
    ui: Readonly<Record<string, unknown>> = {},
  ): Promise<void> {
    const cmd = this.commands.get(id);
    if (!cmd) {
      throw new Error(`Command not found: ${id}`);
    }

    const ctx: CommandContext = {
      kernel: this.getKernel(),
      ui,
    };

    if (cmd.when && !cmd.when(ctx)) {
      throw new Error(`Command "${id}" is disabled in the current context`);
    }

    if (cmd.argsSchema) {
      const err = validateArgsAgainstSchema(args, cmd.argsSchema);
      if (err) {
        throw new Error(`Invalid arguments for "${id}": ${err}`);
      }
    }

    await cmd.run(ctx, args as unknown);
  }
}

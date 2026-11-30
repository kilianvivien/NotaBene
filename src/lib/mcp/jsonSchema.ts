/**
 * The MCP tools' argument schemas as JSON Schema, for native function calling.
 *
 * Generated, not written: the agent's tool definitions must describe exactly
 * what `toolHandlers.ts` accepts, and a second hand-written copy is how the
 * two surfaces drift (plan §3.2, item 2). This covers the Zod subset those
 * schemas use — objects, strings, numbers, booleans, enums, arrays, literals,
 * unions, optional, nullable, defaults and refinements. A refinement is a
 * cross-field rule JSON Schema cannot say; the handler still enforces it and
 * its message comes back to the model as an ordinary tool error.
 */
import type { z } from 'zod';

export type JsonSchema = Record<string, unknown>;

interface Converted {
  schema: JsonSchema;
  optional: boolean;
}

/** The parts of a Zod 4 definition this converter reads. Zod's own types for
 * them are internal (`z.core`), and the subset is small enough to name here. */
interface Def {
  type: string;
  innerType?: z.ZodType;
  defaultValue?: unknown;
  in?: z.ZodType;
  out?: z.ZodType;
  element?: z.ZodType;
  shape?: Record<string, z.ZodType>;
  options?: z.ZodType[];
  entries?: Record<string, string>;
  values?: unknown[];
  checks?: Array<{ _zod: { def: CheckDef } }>;
}

interface CheckDef {
  check: string;
  value?: number;
  minimum?: number;
  maximum?: number;
  format?: string;
}

const defOf = (type: z.ZodType): Def => type._zod.def as unknown as Def;
const checksOf = (def: Def): CheckDef[] =>
  (def.checks ?? []).map((check) => check._zod.def);

function convert(type: z.ZodType): Converted {
  const def = defOf(type);
  const described = (schema: JsonSchema): JsonSchema =>
    type.description ? { ...schema, description: type.description } : schema;

  switch (def.type) {
    case 'optional':
      return { schema: convert(def.innerType!).schema, optional: true };
    // `prefault` is a default that is parsed like input; to a model the two
    // look the same.
    case 'default':
    case 'prefault': {
      const inner = convert(def.innerType!).schema;
      return {
        schema: { ...inner, default: structuredClone(def.defaultValue) },
        optional: true,
      };
    }
    case 'nullable': {
      const inner = convert(def.innerType!);
      return {
        schema: { anyOf: [inner.schema, { type: 'null' }] },
        optional: inner.optional,
      };
    }
    // `.transform()` is a pipe into a transform, `z.preprocess()` a pipe out of
    // one; either way the model writes what the schema side accepts.
    case 'pipe':
      return convert(defOf(def.in!).type === 'transform' ? def.out! : def.in!);
    case 'string': {
      const schema: JsonSchema = { type: 'string' };
      for (const check of checksOf(def)) {
        if (check.check === 'min_length') schema.minLength = check.minimum;
        if (check.check === 'max_length') schema.maxLength = check.maximum;
        if (check.check === 'string_format' && check.format === 'datetime') {
          schema.format = 'date-time';
        }
      }
      return { schema: described(schema), optional: false };
    }
    case 'number': {
      const checks = checksOf(def);
      const schema: JsonSchema = {
        type: checks.some(
          (check) => check.check === 'number_format' && check.format === 'safeint',
        )
          ? 'integer'
          : 'number',
      };
      for (const check of checks) {
        if (check.check === 'greater_than') schema.minimum = check.value;
        if (check.check === 'less_than') schema.maximum = check.value;
      }
      return { schema: described(schema), optional: false };
    }
    case 'boolean':
      return { schema: described({ type: 'boolean' }), optional: false };
    case 'enum':
      return {
        schema: described({ type: 'string', enum: Object.values(def.entries!) }),
        optional: false,
      };
    case 'literal':
      return {
        schema: described(
          def.values!.length === 1
            ? { const: def.values![0] }
            : { enum: [...def.values!] },
        ),
        optional: false,
      };
    case 'array': {
      const schema: JsonSchema = { type: 'array', items: convert(def.element!).schema };
      for (const check of checksOf(def)) {
        if (check.check === 'min_length') schema.minItems = check.minimum;
        if (check.check === 'max_length') schema.maxItems = check.maximum;
      }
      return { schema: described(schema), optional: false };
    }
    case 'object': {
      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      for (const [key, value] of Object.entries(def.shape!)) {
        const converted = convert(value);
        properties[key] = converted.schema;
        if (!converted.optional) required.push(key);
      }
      return {
        schema: described({
          type: 'object',
          properties,
          ...(required.length ? { required } : {}),
        }),
        optional: false,
      };
    }
    // A discriminated union is a union with a discriminator in Zod 4.
    case 'union':
      return {
        schema: described({
          anyOf: def.options!.map((option) => convert(option).schema),
        }),
        optional: false,
      };
    case 'record':
      return { schema: described({ type: 'object' }), optional: false };
    // A note document is recursive (`z.lazy`). The tool accepts it; the model
    // is steered to Markdown, so describing the tree here would only cost
    // tokens on every turn.
    case 'lazy':
    case 'unknown':
    case 'any':
      return { schema: described({ type: 'object' }), optional: false };
    default:
      throw new Error(`jsonSchema: unsupported zod type ${def.type}`);
  }
}

/** A tool's argument schema as the JSON Schema a provider's tool definition
 * takes. Always an object at the root, as every protocol requires. */
export function toolParameters(type: z.ZodType | null): JsonSchema {
  if (!type) return { type: 'object', properties: {} };
  const { schema } = convert(type);
  return schema.type === 'object' ? schema : { type: 'object', properties: {} };
}

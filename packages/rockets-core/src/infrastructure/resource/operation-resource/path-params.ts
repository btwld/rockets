import { withOpenApi } from '@concepta/nestjs-core';
import type {
  StandardJSONSchemaV1,
  StandardSchemaV1,
} from '@standard-schema/spec';
import { z } from 'zod';

/** Runtime extract of `:param` names from a path template. */
export function extractPathParamNames(path: string): string[] {
  const names: string[] = [];
  const re = /:([A-Za-z_][A-Za-z0-9_]*)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(path)) !== null) {
    const name = match[1];
    if (name !== undefined && !names.includes(name)) {
      names.push(name);
    }
  }
  return names;
}

/**
 * Path template syntax core generates params for: literal text plus
 * `:name` placeholders, where `name` is an ASCII identifier
 * (`[A-Za-z_$][A-Za-z0-9_$]*`) followed by the end of the path or one of
 * {@link PLACEHOLDER_DELIMITERS} — so `:fileId.:ext` and `:from-:to` are
 * two placeholders each.
 *
 * Anything else Express's `path-to-regexp` accepts — optional groups
 * (`notes{/:noteId}`), wildcards (`*path`), quoted names (`:"a-b"`),
 * escapes, or a name continuing into a non-ASCII character (`:café`) — is
 * outside this grammar. Such a route keeps the pre-existing behavior: the
 * resource `params` schema as declared (or none) on the whole params map,
 * and no generated path parameters. The type-level `PathParams` mirrors the
 * same grammar.
 */
const UNSUPPORTED_TEMPLATE_CHARS = /[{}*\\"()[\]+?!]/;
const NAME_START = /^[A-Za-z_$]$/;
const NAME_CHAR = /^[A-Za-z0-9_$]$/;
const PLACEHOLDER_DELIMITERS: ReadonlySet<string> = new Set([
  '/',
  '.',
  '-',
  '~',
  ',',
  ';',
  '=',
  '@',
  '&',
  '%',
]);

/**
 * Every placeholder of `path` in order, repeats included, or `undefined`
 * when the path uses syntax outside the supported grammar.
 */
export function parsePathTemplate(path: string): string[] | undefined {
  if (UNSUPPORTED_TEMPLATE_CHARS.test(path)) {
    return undefined;
  }
  const names: string[] = [];
  let index = 0;
  while (index < path.length) {
    if (path[index] !== ':') {
      index += 1;
      continue;
    }
    let end = index + 1;
    if (!NAME_START.test(path[end] ?? '')) {
      return undefined;
    }
    while (NAME_CHAR.test(path[end] ?? '')) {
      end += 1;
    }
    const next = path[end];
    if (next !== undefined && !PLACEHOLDER_DELIMITERS.has(next)) {
      return undefined;
    }
    names.push(path.slice(index + 1, end));
    index = end;
  }
  return names;
}

/** A params schema that validates and documents one generated route. */
export interface OperationParamsSchema {
  readonly '~standard': StandardSchemaV1.Props<
    Record<string, unknown>,
    Record<string, unknown>
  > &
    StandardJSONSchemaV1.Props<
      Record<string, unknown>,
      Record<string, unknown>
    >;
}

/** The params contract of one generated route with a supported path. */
export interface OperationParams {
  readonly placeholders: readonly string[];
  /**
   * The slot schema. `documentedElsewhere` names placeholders an explicit
   * `@ApiParam()` already documents; they stay validated but are left out
   * of the generated parameters so each placeholder has one entry.
   */
  readonly schema: (
    documentedElsewhere: ReadonlySet<string>,
  ) => OperationParamsSchema;
  /** OpenAPI 3.0 JSON Schema of one placeholder's value. */
  readonly describe: (name: string) => Record<string, unknown> | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isConverter(value: unknown): value is StandardJSONSchemaV1.Converter {
  return (
    isRecord(value) &&
    typeof value.input === 'function' &&
    typeof value.output === 'function'
  );
}

/** The JSON Schema bridge `withOpenApi()` attaches, typed. */
function openApiBridge(schema: z.ZodType): StandardJSONSchemaV1.Converter {
  const converter: unknown = Reflect.get(
    withOpenApi(schema)['~standard'],
    'jsonSchema',
  );
  if (!isConverter(converter)) {
    throw new Error('withOpenApi() attached no JSON Schema bridge');
  }
  return converter;
}

/**
 * A path placeholder is present whenever the route matches, so every
 * documented one is required — even when the base field is `.optional()`
 * or `.default()`, which stays accepted at runtime for compatibility.
 */
function allRequired(
  convert: StandardJSONSchemaV1.Converter['input'],
): StandardJSONSchemaV1.Converter['input'] {
  return (options) => {
    const schema = convert(options);
    const properties = schema.properties;
    return isRecord(properties)
      ? { ...schema, required: Object.keys(properties) }
      : schema;
  };
}

/**
 * The value schema for a placeholder the base schema does not name: the
 * base's explicit `.catchall(schema)` when it has one, a string otherwise.
 * A strict (`never`), strip (none) or loose (`unknown`) base has no value
 * schema to offer — the placeholder is the string Express delivers. Any
 * other catchall, refinements and transforms included, applies as declared.
 */
function undeclaredField(baseSchema: z.ZodObject | undefined): z.core.$ZodType {
  const catchall = baseSchema?.def.catchall;
  if (catchall === undefined || catchall instanceof z.ZodNever) {
    return z.string();
  }
  // Only a BARE `unknown` / `any` is the loose marker; one carrying a
  // refinement or check is the author's validator and is kept.
  if (
    (catchall instanceof z.ZodUnknown || catchall instanceof z.ZodAny) &&
    (catchall.def.checks ?? []).length === 0
  ) {
    return z.string();
  }
  return catchall;
}

/** The `definitions` / `$defs` of a converted root schema. */
function localDefinitions(
  root: Record<string, unknown>,
): Record<string, unknown> {
  const definitions = root.definitions ?? root.$defs;
  return isRecord(definitions) ? definitions : {};
}

const LOCAL_REF = /^#\/(?:definitions|\$defs)\/(.+)$/;

/**
 * One property schema with its local `$ref`s replaced by the definitions
 * they point at. A property schema is copied onto a hand-written
 * `@ApiParam()` entry, where no root carries those definitions any more —
 * a `$ref` left in place would dangle. A recursive (or missing) definition
 * cannot be inlined: `undefined` then, and the entry keeps the value
 * schema it had.
 */
function inlineLocalRefs(
  node: unknown,
  definitions: Record<string, unknown>,
  resolving: readonly string[],
): unknown {
  if (Array.isArray(node)) {
    const items = node.map((item) =>
      inlineLocalRefs(item, definitions, resolving),
    );
    return items.includes(undefined) ? undefined : items;
  }
  if (!isRecord(node)) return node;
  const ref = node.$ref;
  const target = typeof ref === 'string' ? LOCAL_REF.exec(ref)?.[1] : undefined;
  if (target !== undefined) {
    if (resolving.includes(target) || !(target in definitions)) {
      return undefined;
    }
    const resolved = inlineLocalRefs(definitions[target], definitions, [
      ...resolving,
      target,
    ]);
    if (!isRecord(resolved)) return undefined;
    const siblings = Object.fromEntries(
      Object.entries(node).filter(([key]) => key !== '$ref'),
    );
    return { ...resolved, ...siblings };
  }
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    const inlined = inlineLocalRefs(value, definitions, resolving);
    if (inlined === undefined && value !== undefined) return undefined;
    copy[key] = inlined;
  }
  return copy;
}

/** Own keys of `source` named in `keys`, and nothing else. */
function pick(
  source: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      picked[key] = source[key];
    }
  }
  return picked;
}

/**
 * The path-params contract of ONE generated route: what its `@Param()`
 * slot validates (400 before the handler runs) and what Swagger expands
 * into one required path parameter per placeholder.
 *
 * The resource `params` schema describes the BASE path; an operation path
 * adds placeholders of its own (`notes/:noteId`), and the base schema may
 * leave some base placeholders out. Validation is split, never merged:
 *
 * - the base schema parses ONLY its own declared keys, so a strict base,
 *   and its refinements and overwrites, never see another placeholder;
 * - every other placeholder parses through the base's explicit catchall,
 *   or as a required string;
 * - each part parses once, asynchronously from the start
 *   (`safeParseAsync`), so an async transform or refinement runs once per
 *   request rather than once for a failed sync attempt and again async;
 * - the outputs are combined, and every issue is reported.
 *
 * Returns `undefined` when the route keeps the legacy slot — the resource
 * schema as declared, or none: a path outside the supported grammar (see
 * {@link parsePathTemplate}), or a route with no placeholders.
 */
export function compileOperationParams(
  resourcePath: string,
  baseSchema: z.ZodObject | undefined,
  operationPath: string,
  label: string,
): OperationParams | undefined {
  const baseNames = parsePathTemplate(resourcePath);
  const operationNames = parsePathTemplate(operationPath);
  if (baseNames === undefined || operationNames === undefined) {
    return undefined;
  }

  const placeholders = [...baseNames, ...operationNames];
  const repeated = placeholders.find(
    (name, index) => placeholders.indexOf(name) !== index,
  );
  if (repeated !== undefined) {
    throw new Error(
      `${label}: path param ":${repeated}" appears more than once on ` +
        `"${resourcePath}" + "${operationPath}". Rename one — a route ` +
        `carries one value per name.`,
    );
  }
  if (placeholders.length === 0) {
    return undefined;
  }

  const declared: Readonly<Record<string, z.core.$ZodType>> =
    baseSchema === undefined ? {} : baseSchema.shape;
  const declaredKeys = Object.keys(declared);
  const extraField = undeclaredField(baseSchema);
  const extraKeys = placeholders.filter(
    (name) => !Object.prototype.hasOwnProperty.call(declared, name),
  );
  const extras =
    extraKeys.length === 0
      ? undefined
      : z.object(Object.fromEntries(extraKeys.map((key) => [key, extraField])));
  const fieldFor = (name: string): z.core.$ZodType =>
    declared[name] ?? extraField;

  async function validate(
    value: unknown,
  ): Promise<StandardSchemaV1.Result<Record<string, unknown>>> {
    const raw = isRecord(value) ? value : {};
    const parts: Array<readonly [z.ZodObject, readonly string[]]> = [];
    if (baseSchema !== undefined) parts.push([baseSchema, declaredKeys]);
    if (extras !== undefined) parts.push([extras, extraKeys]);
    const results = await Promise.all(
      parts.map(([schema, keys]) => schema.safeParseAsync(pick(raw, keys))),
    );
    const issues = results.flatMap((result) =>
      result.success ? [] : result.error.issues,
    );
    if (issues.length > 0) {
      return { issues };
    }
    const combined: Record<string, unknown> = {};
    for (const result of results) {
      if (result.success) Object.assign(combined, result.data);
    }
    return { value: combined };
  }

  const describeAll = openApiBridge(
    z.object(
      Object.fromEntries(placeholders.map((name) => [name, fieldFor(name)])),
    ),
  );

  return {
    placeholders,
    schema: (documentedElsewhere) => {
      const documented = placeholders.filter(
        (name) => !documentedElsewhere.has(name),
      );
      const bridge = openApiBridge(
        z.object(
          Object.fromEntries(documented.map((name) => [name, fieldFor(name)])),
        ),
      );
      return {
        '~standard': {
          version: 1,
          vendor: 'rockets',
          validate,
          jsonSchema: {
            input: allRequired(bridge.input),
            output: allRequired(bridge.output),
          },
        },
      };
    },
    describe: (name) => {
      const root = describeAll.input({ target: 'openapi-3.0' });
      const properties = root.properties;
      const property: unknown = isRecord(properties)
        ? properties[name]
        : undefined;
      const inlined = inlineLocalRefs(property, localDefinitions(root), []);
      return isRecord(inlined) ? inlined : undefined;
    },
  };
}

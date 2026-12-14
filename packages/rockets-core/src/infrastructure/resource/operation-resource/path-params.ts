import { withOpenApi } from '@concepta/nestjs-core';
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
 * The path-params schema of ONE generated route: what its `@Param()` slot
 * validates (400 before the handler runs) and what Swagger expands into one
 * required path parameter per placeholder.
 *
 * The resource `params` schema describes the BASE path only. An operation
 * path adds placeholders of its own (`notes/:noteId`), and a base schema
 * may leave some base placeholders out. Every placeholder no schema names
 * is added as a required `z.string()` — what Express delivers — through
 * `safeExtend`, so the route still parses ONCE:
 *
 * - each base field (coercion, transforms, brands) runs once, on its own key;
 * - the base's object-level checks (`.refine()`, `.check()`) run once, on
 *   the combined params;
 * - a strict base accepts the operation's placeholders, because they are
 *   now declared keys rather than unknown ones.
 *
 * When the base schema already names every placeholder it is returned as
 * is, so a base-only route keeps exactly the schema it declared.
 */
export function compileOperationParamsSchema(
  resourcePath: string,
  baseSchema: z.ZodObject | undefined,
  operationPath: string,
  label: string,
): z.ZodObject | undefined {
  const baseNames = extractPathParamNames(resourcePath);
  const operationNames = extractPathParamNames(operationPath);

  const repeated = operationNames.find((name) => baseNames.includes(name));
  if (repeated !== undefined) {
    throw new Error(
      `${label}: path param ":${repeated}" appears on both the resource ` +
        `path "${resourcePath}" and the operation path "${operationPath}". ` +
        `Rename one — a route carries one value per name.`,
    );
  }

  const placeholders = [...baseNames, ...operationNames];
  const declared = baseSchema === undefined ? {} : baseSchema.shape;
  for (const [key, field] of Object.entries(declared)) {
    if (!baseNames.includes(key)) {
      throw new Error(
        `${label}: params.${key} is not a :param on path "${resourcePath}"`,
      );
    }
    // A path placeholder is always present on a matched route; an
    // optional (or defaulted) field would document a non-required path
    // parameter, which OpenAPI does not allow.
    if (field._zod.optin === 'optional') {
      throw new Error(
        `${label}: params.${key} is optional, but a path param is always ` +
          `present. Remove .optional() / .default() from it.`,
      );
    }
  }

  const undeclared = placeholders.filter(
    (name) => !Object.prototype.hasOwnProperty.call(declared, name),
  );
  if (undeclared.length === 0) {
    return baseSchema;
  }

  const added = Object.fromEntries(
    undeclared.map((name) => [name, z.string()]),
  );
  // Bridged, never named: path params are documented one by one.
  return withOpenApi(
    baseSchema === undefined ? z.object(added) : baseSchema.safeExtend(added),
  );
}

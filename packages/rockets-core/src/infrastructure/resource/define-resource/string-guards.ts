export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function isNonEmptyStringArray(
  value: unknown,
): value is readonly string[] {
  return (
    Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString)
  );
}

export function isNonEmptyStringOrStringArray(
  value: unknown,
): value is string | readonly string[] {
  return isNonEmptyString(value) || isNonEmptyStringArray(value);
}

/** A loop, not `/\/+$/`: that regex is quadratic on a long run of slashes. */
export function stripTrailingSlashes(path: string): string {
  let end = path.length;
  while (path[end - 1] === '/') end -= 1;
  return path.slice(0, end);
}

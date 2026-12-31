// What to tell someone about a failure: the error's own words, or the fallback when it has none.
export function messageOf(error: unknown, fallback = 'Something went wrong. Try again.'): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

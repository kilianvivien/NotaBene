const PROBLEMS = [
  'apple_unavailable',
  'not_downloaded',
  'no_key',
  'key_refused',
  'offline',
  'busy',
  'read_only',
];

/** Why reading stopped, as a key under `searchModel.problem`. */
export function searchProblem(code: string): string {
  return PROBLEMS.includes(code) ? code : 'stopped';
}

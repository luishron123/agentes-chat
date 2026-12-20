/** Expo Router can expose a literal colon in a dynamic id such as coding:t3. Compare only that
 * equivalent spelling. A slash, query, fragment or second encoding still identifies a different path. */
export function samePictureRoute(pathname: string, expected: string) {
  return pathname === expected || pathname === expected.replace(/%3a/gi, ":");
}

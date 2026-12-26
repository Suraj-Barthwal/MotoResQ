/** Only same-site paths: "//evil.example" and "/\evil.example" would leave the app. */
export function safeNext(value: string | null): string | null {
  return value && /^\/(?![/\\])[\w\-/]*(\?need=[a-z0-9_]+)?$/.test(value) ? value : null
}
